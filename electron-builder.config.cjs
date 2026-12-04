module.exports = {
  appId: 'BetterSplice.Desktop',
  productName: 'Better Splice',
  directories: { output: 'release' },
  files: [
    'desktop.cjs', 'server.cjs', 'updater.cjs', 'preload.cjs', 'index.html', 'app.js',
    'notification.js', 'update-ui.js', 'waveform.js', 'style.css', 'wavs-ui.css', 'assets/**/*'
  ],
  win: { icon: 'assets/better-splice.ico', target: 'nsis' },
  nsis: {
    oneClick: true,
    perMachine: false,
    deleteAppDataOnUninstall: false,
    createDesktopShortcut: true,
    createStartMenuShortcut: true,
    shortcutName: 'Better Splice',
    installerIcon: 'assets/better-splice.ico',
    uninstallerIcon: 'assets/better-splice.ico',
    artifactName: 'Better-Splice-Setup-${version}-${arch}.${ext}'
  },
  publish: [{ provider: 'github', owner: 'beatsbyteezo-creator', repo: 'Better-Splice', private: false }]
};
