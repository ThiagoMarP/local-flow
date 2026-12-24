class LoginItemService {
  constructor({ app, projectRoot } = {}) {
    this.app = app;
    this.projectRoot = projectRoot;
  }

  // --hidden tells main that Windows started the app. Whether the dashboard
  // opens then is up to the "Iniciar minimizado" setting.
  apply(enabled) {
    const args = ["--hidden"];
    if (!this.app.isPackaged) {
      args.unshift(this.projectRoot);
    }
    this.app.setLoginItemSettings({
      openAtLogin: Boolean(enabled),
      path: process.execPath,
      args,
    });
    return this.get();
  }

  // Startup check. Writes only when the entry differs from the setting: apply()
  // also marks the entry as approved, so calling it on every start would turn
  // back on what the user disabled in the Task Manager.
  sync(enabled) {
    const current = this.get();
    if (Boolean(current?.openAtLogin) === Boolean(enabled)) return current;
    return this.apply(enabled);
  }

  get() {
    return this.app.getLoginItemSettings({
      path: process.execPath,
      args: this.app.isPackaged
        ? ["--hidden"]
        : [this.projectRoot, "--hidden"],
    });
  }
}

module.exports = { LoginItemService };

