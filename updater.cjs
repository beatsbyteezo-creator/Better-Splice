const { app } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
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
  const pendingPath = path.join(app.getPath('userData'),'pending-update.json');
  try {
    const pending = JSON.parse(fs.readFileSync(pendingPath,'utf8'));
    if (pending.currentVersion === update.currentVersion && typeof pending.version === 'string') {
      update = { ...update,status:'available',required:true,version:pending.version,notes:pending.notes,percent:0 };
    }
  } catch (error) {
    if (error.code !== 'ENOENT') console.error('Atualização pendente:',error.message);
  }
  let initialCheck = true;
  let verified = false;
  autoUpdater.on('update-available',info => {
    verified = true;
    const window = getWindow();
    const required = Boolean(update.required || initialCheck || (window && !window.isVisible() && !window.isMinimized()));
    const status = update.status === 'preparing' ? 'preparing' : 'available';
    report({status,required,version:info.version,notes:info.releaseNotes || '',percent:0,message:''});
    try {
      fs.writeFileSync(pendingPath,JSON.stringify({
        currentVersion:update.currentVersion,version:update.version,notes:update.notes
      }));
    } catch (error) { console.error('Atualização pendente:',error.message); }
  });
  autoUpdater.on('update-not-available',() => {
    verified = false;
    if (!['available','preparing','error'].includes(update.status)) return;
    report({status:'idle',required:false,version:null,notes:'',percent:0});
    try { fs.rmSync(pendingPath,{force:true}); }
    catch (error) { console.error('Atualização pendente:',error.message); }
  });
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
    if (update.status === 'installing') {
      report({status:'error',message:'A atualização não foi concluída. Tente novamente.'});
    }
  });
  let checking;
  function check() {
    if (['downloading','installing'].includes(update.status)) return;
    if (checking) return checking;
    checking = autoUpdater.checkForUpdates().catch(error => {
      console.error('Verificação de atualização:',error.message);
      throw error;
    }).finally(() => { checking = null; initialCheck = false; });
    return checking;
  }
  const initial = setTimeout(() => check()?.catch(() => {}),2500);
  const interval = setInterval(() => check()?.catch(() => {}),10 * 60 * 1000);
  return {
    state:() => update,
    requirePending() {
      if (update.version && !update.required) report({required:true});
    },
    start() {
      if (!['available','error'].includes(update.status)) return update;
      report({status:'preparing',percent:0,message:''});
      Promise.resolve().then(async () => {
        await (checking || (!verified && check()));
        if (update.status !== 'preparing') return;
        if (!verified) throw new Error('Nenhuma atualização verificada.');
        report({status:'downloading',percent:0,message:''});
        await autoUpdater.downloadUpdate();
      }).catch(error => {
        console.error('Download da atualização:',error.message);
        report({status:'error',message:'A atualização não foi concluída. Tente novamente.'});
      });
      return update;
    },
    close() { clearTimeout(initial); clearTimeout(restart); clearInterval(interval); }
  };
}

module.exports = { createUpdater };
