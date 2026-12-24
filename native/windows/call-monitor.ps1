# Tells which programs have the microphone open, so the app can offer to record
# a call. Every two seconds it asks Windows for the audio sessions and, when the
# answer changed, writes one JSON line on stdout:
#   {"event":"ready"}
#   {"event":"apps","apps":[{"name":"discord","capture":true,"render":true,"titles":[]}]}
#
# "capture" is an open microphone and "render" is sound being played. A program
# only shows up after opening the microphone. Window titles are sent only for a
# browser with the microphone open: the title is what tells Meet from any other
# page. No audio is read, and nothing is written to disk.
#
# The per-app microphone history in the registry looks simpler, but Windows can
# stop updating it. The audio sessions are what is really open.
$ErrorActionPreference = "Stop"
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)

Add-Type -TypeDefinition @"
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

[ComImport, Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")]
class MMDeviceEnumeratorCom {}

[ComImport, Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IMMDeviceEnumerator {
    [PreserveSig] int EnumAudioEndpoints(int flow, int stateMask, out IMMDeviceCollection devices);
}

[ComImport, Guid("0BD7A1BE-7A1A-44DB-8397-CC5392387B5E"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IMMDeviceCollection {
    [PreserveSig] int GetCount(out int count);
    [PreserveSig] int Item(int index, out IMMDevice device);
}

[ComImport, Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IMMDevice {
    [PreserveSig] int Activate(ref Guid iid, int context, IntPtr parameters,
        [MarshalAs(UnmanagedType.IUnknown)] out object instance);
}

// Methods nobody calls here keep their place in the interface.
[ComImport, Guid("77AA99A0-1BD6-484F-8BC7-2C654C9A9B6F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IAudioSessionManager2 {
    [PreserveSig] int GetAudioSessionControl();
    [PreserveSig] int GetSimpleAudioVolume();
    [PreserveSig] int GetSessionEnumerator(out IAudioSessionEnumerator sessions);
}

[ComImport, Guid("E2F5BB11-0570-40CA-ACDD-3AA01277DEE8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IAudioSessionEnumerator {
    [PreserveSig] int GetCount(out int count);
    [PreserveSig] int GetSession(int index, [MarshalAs(UnmanagedType.IUnknown)] out object session);
}

[ComImport, Guid("BFB7FF88-7239-4FC9-8FA2-07C950BE9C6D"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IAudioSessionControl2 {
    [PreserveSig] int GetState(out int state);
    [PreserveSig] int GetDisplayName();
    [PreserveSig] int SetDisplayName();
    [PreserveSig] int GetIconPath();
    [PreserveSig] int SetIconPath();
    [PreserveSig] int GetGroupingParam();
    [PreserveSig] int SetGroupingParam();
    [PreserveSig] int RegisterAudioSessionNotification();
    [PreserveSig] int UnregisterAudioSessionNotification();
    [PreserveSig] int GetSessionIdentifier();
    [PreserveSig] int GetSessionInstanceIdentifier();
    [PreserveSig] int GetProcessId(out uint processId);
}

public static class LocalFlowCalls {
    const int POLL_MS = 2000;
    const int RENDER = 0;
    const int CAPTURE = 1;
    const int DEVICE_STATE_ACTIVE = 1;
    const int CLSCTX_ALL = 23;
    const int SESSION_ACTIVE = 1;
    const uint TH32CS_SNAPPROCESS = 2;

    static readonly HashSet<string> Browsers = new HashSet<string> {
        "chrome", "msedge", "firefox", "brave", "opera", "vivaldi", "arc", "zen", "comet", "chromium"
    };

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    struct PROCESSENTRY32 {
        public uint size; public uint usage; public uint processId; public IntPtr heapId;
        public uint moduleId; public uint threads; public uint parentId; public int priority; public uint flags;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 260)] public string file;
    }

    [DllImport("kernel32.dll", SetLastError = true)]
    static extern IntPtr CreateToolhelp32Snapshot(uint flags, uint processId);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, EntryPoint = "Process32FirstW")]
    static extern bool Process32First(IntPtr snapshot, ref PROCESSENTRY32 entry);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, EntryPoint = "Process32NextW")]
    static extern bool Process32Next(IntPtr snapshot, ref PROCESSENTRY32 entry);
    [DllImport("kernel32.dll")]
    static extern bool CloseHandle(IntPtr handle);

    delegate bool EnumWindowsProc(IntPtr window, IntPtr parameter);
    [DllImport("user32.dll")]
    static extern bool EnumWindows(EnumWindowsProc callback, IntPtr parameter);
    [DllImport("user32.dll")]
    static extern bool IsWindowVisible(IntPtr window);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    static extern int GetWindowText(IntPtr window, StringBuilder text, int length);
    [DllImport("user32.dll")]
    static extern uint GetWindowThreadProcessId(IntPtr window, out uint processId);

    static readonly HashSet<string> Seen = new HashSet<string>();
    static string last = "";

    static void Release(object instance) {
        if (instance != null && Marshal.IsComObject(instance)) Marshal.ReleaseComObject(instance);
    }

    static HashSet<uint> ActiveProcesses(int flow) {
        var found = new HashSet<uint>();
        object enumerator = new MMDeviceEnumeratorCom();
        IMMDeviceCollection devices = null;
        try {
            if (((IMMDeviceEnumerator)enumerator).EnumAudioEndpoints(flow, DEVICE_STATE_ACTIVE, out devices) != 0) return found;
            int deviceCount;
            devices.GetCount(out deviceCount);
            for (int i = 0; i < deviceCount; i++) {
                IMMDevice device = null;
                object manager = null;
                IAudioSessionEnumerator sessions = null;
                try {
                    if (devices.Item(i, out device) != 0) continue;
                    Guid iid = typeof(IAudioSessionManager2).GUID;
                    if (device.Activate(ref iid, CLSCTX_ALL, IntPtr.Zero, out manager) != 0) continue;
                    if (((IAudioSessionManager2)manager).GetSessionEnumerator(out sessions) != 0) continue;
                    int sessionCount;
                    sessions.GetCount(out sessionCount);
                    for (int j = 0; j < sessionCount; j++) {
                        object session = null;
                        try {
                            if (sessions.GetSession(j, out session) != 0) continue;
                            var control = (IAudioSessionControl2)session;
                            int state;
                            uint processId;
                            if (control.GetState(out state) != 0 || state != SESSION_ACTIVE) continue;
                            control.GetProcessId(out processId);
                            if (processId != 0) found.Add(processId);
                        } finally { Release(session); }
                    }
                } finally { Release(sessions); Release(manager); Release(device); }
            }
        } finally { Release(devices); Release(enumerator); }
        return found;
    }

    static Dictionary<uint, PROCESSENTRY32> Processes() {
        var all = new Dictionary<uint, PROCESSENTRY32>();
        IntPtr snapshot = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
        if (snapshot == new IntPtr(-1)) return all;
        try {
            var entry = new PROCESSENTRY32();
            entry.size = (uint)Marshal.SizeOf(typeof(PROCESSENTRY32));
            for (bool more = Process32First(snapshot, ref entry); more; more = Process32Next(snapshot, ref entry)) {
                all[entry.processId] = entry;
            }
        } finally { CloseHandle(snapshot); }
        return all;
    }

    static string NameOf(PROCESSENTRY32 entry) {
        string name = entry.file.ToLowerInvariant();
        return name.EndsWith(".exe") ? name.Substring(0, name.Length - 4) : name;
    }

    // WhatsApp and Teams draw their pages with WebView2, which is the one that
    // opens the microphone: the program is the one that started it.
    static string ProgramOf(uint processId, Dictionary<uint, PROCESSENTRY32> processes) {
        PROCESSENTRY32 entry;
        for (int depth = 0; depth < 6 && processes.TryGetValue(processId, out entry); depth++) {
            string name = NameOf(entry);
            if (name != "msedgewebview2") return name;
            processId = entry.parentId;
        }
        return null;
    }

    static List<string> TitlesOf(string program, Dictionary<uint, PROCESSENTRY32> processes) {
        var titles = new List<string>();
        EnumWindows((window, parameter) => {
            if (!IsWindowVisible(window)) return true;
            uint processId;
            GetWindowThreadProcessId(window, out processId);
            PROCESSENTRY32 entry;
            if (!processes.TryGetValue(processId, out entry) || NameOf(entry) != program) return true;
            var text = new StringBuilder(512);
            if (GetWindowText(window, text, text.Capacity) > 0) titles.Add(text.ToString());
            return true;
        }, IntPtr.Zero);
        titles.Sort(StringComparer.Ordinal);
        return titles;
    }

    static string Quote(string value) {
        var json = new StringBuilder("\"");
        foreach (char c in value) {
            if (c == '"' || c == '\\') json.Append('\\').Append(c);
            else if (c < ' ' || char.IsSurrogate(c)) json.Append(' ');
            else json.Append(c);
        }
        return json.Append('"').ToString();
    }

    static string Snapshot() {
        var capturing = ActiveProcesses(CAPTURE);
        if (capturing.Count == 0 && Seen.Count == 0) return "{\"event\":\"apps\",\"apps\":[]}";
        var processes = Processes();
        var capture = new SortedSet<string>(StringComparer.Ordinal);
        foreach (uint processId in capturing) {
            string program = ProgramOf(processId, processes);
            if (program != null) { capture.Add(program); Seen.Add(program); }
        }
        var render = new HashSet<string>();
        foreach (uint processId in ActiveProcesses(RENDER)) {
            string program = ProgramOf(processId, processes);
            if (program != null) render.Add(program);
        }
        var listed = new SortedSet<string>(capture, StringComparer.Ordinal);
        foreach (string program in Seen) if (render.Contains(program)) listed.Add(program);
        // Quiet again: back to asking only about microphones.
        Seen.IntersectWith(listed);
        var apps = new List<string>();
        foreach (string program in listed) {
            var titles = new List<string>();
            if (capture.Contains(program) && Browsers.Contains(program)) {
                foreach (string title in TitlesOf(program, processes)) titles.Add(Quote(title));
            }
            apps.Add("{\"name\":" + Quote(program) +
                ",\"capture\":" + (capture.Contains(program) ? "true" : "false") +
                ",\"render\":" + (render.Contains(program) ? "true" : "false") +
                ",\"titles\":[" + string.Join(",", titles.ToArray()) + "]}");
        }
        return "{\"event\":\"apps\",\"apps\":[" + string.Join(",", apps.ToArray()) + "]}";
    }

    static void Write(string line) {
        Console.Out.WriteLine(line);
        Console.Out.Flush();
    }

    // The app holds the other end of stdin. When it is gone, so is this.
    static void ExitWithParent() {
        var thread = new Thread(() => {
            while (Console.In.ReadLine() != null) { }
            Environment.Exit(0);
        });
        thread.IsBackground = true;
        thread.Start();
    }

    public static void Run() {
        Write("{\"event\":\"ready\"}");
        ExitWithParent();
        while (true) {
            // A device unplugged halfway through: the next round sees it right.
            try {
                string line = Snapshot();
                if (line != last) { last = line; Write(line); }
            } catch (COMException) { } catch (InvalidCastException) { }
            Thread.Sleep(POLL_MS);
        }
    }
}
"@

[LocalFlowCalls]::Run()
