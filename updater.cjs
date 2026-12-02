const { app } = require('electron');
const { autoUpdater } = require('electron-updater');

function createUpdater(getWindow) {
  let update = { status:'idle', currentVersion:app.getVersion(), enabled:app.isPackaged && process.platform === 'win32' };
  function report(next) {
    update = { ...update,...next };
    const window = getWindow();
    if (window && !window.isDestroyed()) window.webContents.send('update-status',update);
  }
  if (!update.enabled) return { state:() => update,start:() => update,close:() => {} };

  autoUpdater.autoDownload = false;
  autoUpdater.autoInstallOnAppQuit = false;
  autoUpdater.allowPrerelease = false;
  autoUpdater.on('update-available',info => report({
    status:'available', version:info.version, notes:info.releaseNotes || '', percent:0
  }));
  autoUpdater.on('download-progress',progress => report({
    status:'downloading',percent:Math.min(100,Math.max(0,Number(progress.percent) || 0))
  }));
  let restart;
  autoUpdater.on('update-downloaded',() => {
    report({status:'installing',percent:100});
    restart = setTimeout(() => {
      try { autoUpdater.quitAndInstall(true,true); }
      catch { report({status:'error',message:'Não foi possível instalar a atualização.'}); }
    },1200);
  });
  autoUpdater.on('error',error => {
    console.error('Better Splice updater:',error.message);
    if (update.status === 'downloading' || update.status === 'installing') {
      report({status:'error',message:'A atualização não foi concluída. Tente novamente.'});
    }
  });
  function check() {
    if (['downloading','installing'].includes(update.status)) return;
    autoUpdater.checkForUpdates().catch(error => console.error('Verificação de atualização:',error.message));
  }
  const initial = setTimeout(check,2500);
  const interval = setInterval(check,60 * 60 * 1000);
  return {
    state:() => update,
    start() {
      if (!['available','error'].includes(update.status)) return update;
      report({status:'downloading',percent:0,message:''});
      autoUpdater.downloadUpdate().catch(error => {
        console.error('Download da atualização:',error.message);
        report({status:'error',message:'A atualização não foi concluída. Tente novamente.'});
      });
      return update;
    },
    close() { clearTimeout(initial); clearTimeout(restart); clearInterval(interval); }
  };
}

module.exports = { createUpdater };
