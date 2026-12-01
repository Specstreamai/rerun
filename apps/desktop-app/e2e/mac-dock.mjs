// A Mac only: an app without its Dock icon is out of Cmd+Tab too (RER-540, RER-545).
export const inMacDock = (app) => app.evaluate(({ app: electron }) => process.platform !== 'darwin' || electron.dock.isVisible())
