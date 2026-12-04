const { app, BrowserWindow, dialog, shell, ipcMain, session, Tray, Menu, nativeImage } = require('electron');
const path = require('node:path');
const fs = require('node:fs/promises');
const { startServer } = require('./server.cjs');
const { createUpdater } = require('./updater.cjs');

let window;
let backend;
let updater;
let signInWindow;
let signInReady = false;
let tray;
let quitting = false;
let catalogSession;
let accountRefresh;
const splicePartition = 'persist:better-splice-catalog';
const signInUrl = 'https://splice.com/accounts/sign-in?continueToPath=%2Fsounds';
const appIcon = path.join(__dirname,'assets','better-splice.ico');

function restoreWindow() {
  if (!window || window.isDestroyed()) return;
  if (window.isMinimized()) window.restore();
  if (!window.isVisible()) {
    updater?.requirePending?.();
    window.show();
  }
  window.focus();
  if (signInReady && signInWindow && !signInWindow.isDestroyed() && !signInWindow.isVisible()) signInWindow.show();
}

function profileImageFromPage() {
  const attribute = 'avatar|profile|account|user.?menu';
  const label = new RegExp(attribute,'i');
  const controls = document.querySelectorAll('header button, header a, nav button, nav a, [role="banner"] button, header [class*="avatar" i], nav [class*="avatar" i], [data-qa], [data-testid]');
  for (const control of controls) {
    const hints = ['aria-label','title','data-qa','data-testid','class'].map(key => control.getAttribute(key) || '').join(' ');
    if (!label.test(hints)) continue;
    const image = control.matches('img') ? control : control.querySelector('img');
    if (image?.currentSrc || image?.src) return {url:image.currentSrc || image.src};
    const avatar = control.querySelector('[class*="avatar" i]') || (control.matches('[class*="avatar" i]') ? control : null);
    const element = avatar || control;
    const background = getComputedStyle(element).backgroundImage.match(/^url\(["']?(https:[^"')]+)["']?\)$/i);
    if (background) return {url:background[1]};
    if (avatar) {
      const rect = avatar.getBoundingClientRect();
      if (rect.width >= 16 && rect.width <= 60 && rect.height >= 16 && rect.height <= 60 &&
          rect.x >= 0 && rect.y >= 0 && rect.right <= innerWidth && rect.bottom <= innerHeight) {
        return {crop:{x:Math.floor(rect.x),y:Math.floor(rect.y),width:Math.floor(rect.width),height:Math.floor(rect.height)}};
      }
    }
  }
  return null;
}

async function readProfilePhoto() {
  const reader = new BrowserWindow({
    show:false, width:1200, height:760,
    webPreferences:{partition:splicePartition,sandbox:true,contextIsolation:true,nodeIntegration:false}
  });
  reader.webContents.setWindowOpenHandler(() => ({action:'deny'}));
  for (const event of ['will-navigate','will-redirect']) {
    reader.webContents.on(event, (navigation,url) => {
      if (URL.parse(url)?.origin !== 'https://splice.com') navigation.preventDefault();
    });
  }
  let timeout;
  try {
    const read = (async () => {
      await reader.loadURL('https://splice.com/sounds/search/samples');
      let source;
      for (let attempt = 0; attempt < 5 && !source; attempt++) {
        source = await reader.webContents.executeJavaScript('(' + profileImageFromPage.toString() + ')()');
        if (!source) await new Promise(resolve => setTimeout(resolve,300));
      }
      if (source?.crop) {
        const image = await reader.webContents.capturePage(source.crop);
        return image.isEmpty() ? null : image.toDataURL();
      }
      const url = URL.parse(source?.url || '');
      if (url?.protocol !== 'https:' || url.username || url.password) return null;
      if (!['splice.com','cloudinary.com','gravatar.com','googleusercontent.com','amazonaws.com','imgix.net'].some(domain =>
        url.hostname === domain || url.hostname.endsWith('.' + domain))) return null;
      const response = await catalogSession.fetch(url.href,{redirect:'error',credentials:'omit',signal:AbortSignal.timeout(3500)});
      const type = (response.headers.get('content-type') || '').split(';')[0];
      if (!response.ok || !/^image\/(png|jpeg|webp|avif|gif)$/.test(type)) return null;
      const parts = [];
      let size = 0;
      for await (const part of response.body) {
        size += part.length;
        if (size > 700000) return null;
        parts.push(part);
      }
      return size ? 'data:' + type + ';base64,' + Buffer.concat(parts).toString('base64') : null;
    })();
    return await Promise.race([read,new Promise(resolve => { timeout = setTimeout(() => resolve(null),6500); })]);
  } catch { return null; }
  finally { clearTimeout(timeout); if (!reader.isDestroyed()) reader.destroy(); }
}

async function refreshAccount(confirmedLogin = false) {
  if (accountRefresh) {
    if (!confirmedLogin) return accountRefresh;
    await accountRefresh.catch(() => {});
  }
  accountRefresh = (async () => {
    const access = await backend.refreshSpliceAccess();
    const signedIn = confirmedLogin || access.packs || access.samples;
    const avatar = signedIn ? await readProfilePhoto() : null;
    return { ...access, signedIn, avatar };
  })().finally(() => { accountRefresh = null; });
  return accountRefresh;
}

function hasSpliceAccountOnPage() {
  if (!/^\/sounds(?:\/|$)/.test(location.pathname)) return false;
  const account = document.querySelector([
    'header [aria-label*="account" i]', 'nav [aria-label*="profile" i]',
    '[data-qa*="user-menu" i]', '[data-testid*="profile-avatar" i]',
    'header [class*="avatar" i]', 'nav [class*="avatar" i]'
  ].join(','));
  if (account && account.getClientRects().length) return true;
  const credits = /^\s*\d[\d,.]*\s+credits?\s*$/i;
  return [...document.querySelectorAll('span,a,button')].some(node =>
    !node.childElementCount && credits.test(node.textContent) && node.getClientRects().length);
}

function welcomeFile() {
  return path.join(app.getPath('userData'),'welcome-completed');
}
function allowSignIn(url) {
  const target = URL.parse(url);
  if (target?.protocol !== 'https:') return false;
  return target.hostname === 'splice.com' || target.hostname.endsWith('.splice.com') ||
    ['accounts.google.com','appleid.apple.com'].includes(target.hostname);
}

function spliceLoginReady() {
  return [...document.querySelectorAll('input[type="email"],input[type="password"],input[autocomplete="username"],input[name="email"]')]
    .some(input => input.getClientRects().length && getComputedStyle(input).visibility === 'visible');
}

function openSpliceSignIn() {
  if (signInWindow) { if (signInReady) signInWindow.focus(); return Promise.resolve(null); }
  const popup = new BrowserWindow({
    parent:window, title:'Entrar no Splice', width:910, height:730,
    icon:appIcon, show:false, backgroundColor:'#231e2c',
    autoHideMenuBar:true,
    webPreferences:{partition:splicePartition,sandbox:true,contextIsolation:true,nodeIntegration:false,backgroundThrottling:false}
  });
  signInWindow = popup;
  let confirmedLogin = false;
  let poll;
  let loginPoll;
  let loadingError;
  const deadline = setTimeout(() => {
    loadingError = 'O Splice demorou para abrir. Tente conectar novamente.';
    popup.close();
  },24000);
  let accountCheck = 0;
  async function checkSignedIn(attempt = 0, generation = ++accountCheck) {
    if (popup.isDestroyed() || generation !== accountCheck) return;
    const current = URL.parse(popup.webContents.getURL());
    if (!current || current.origin !== 'https://splice.com' || !/^\/sounds(?:\/|$)/.test(current.pathname)) return;
    try {
      const found = await popup.webContents.executeJavaScript('(' + hasSpliceAccountOnPage.toString() + ')()');
      if (popup.isDestroyed() || generation !== accountCheck) return;
      if (found) {
        confirmedLogin = true;
        await catalogSession.cookies.flushStore().catch(() => {});
        if (!popup.isDestroyed()) popup.close();
        return;
      }
    } catch { /* The page may still be navigating. */ }
    if (attempt < 28 && !popup.isDestroyed() && generation === accountCheck) {
      poll = setTimeout(() => checkSignedIn(attempt + 1,generation),350);
    }
  }
  function checkNewPage() {
    clearTimeout(poll);
    void checkSignedIn();
    clearTimeout(loginPoll);
    if (!signInReady) void revealWhenReady();
  }
  let loginCheck = 0;
  async function revealWhenReady(generation = ++loginCheck) {
    if (popup.isDestroyed() || signInReady || generation !== loginCheck) return;
    const current = URL.parse(popup.webContents.getURL());
    if (!current || !allowSignIn(current.href)) return;
    let ready = ['accounts.google.com','appleid.apple.com'].includes(current.hostname);
    if ((current.hostname === 'splice.com' && /^\/accounts\//.test(current.pathname)) ||
        (current.hostname === 'auth.splice.com' && /^\/u\/login(?:\/|$)/.test(current.pathname))) {
      try { ready = await popup.webContents.executeJavaScript('(' + spliceLoginReady.toString() + ')()'); }
      catch { /* The official page may still be navigating. */ }
    }
    if (popup.isDestroyed() || generation !== loginCheck) return;
    if (ready && popup.webContents.getURL() === current.href) {
      signInReady = true;
      clearTimeout(deadline);
      if (window && !window.isDestroyed()) {
        window.webContents.send('splice-sign-in-ready');
        if (window.isVisible()) popup.show();
      }
      return;
    }
    loginPoll = setTimeout(() => revealWhenReady(generation),150);
  }
  popup.webContents.on('did-finish-load',checkNewPage);
  popup.webContents.on('did-navigate-in-page',(_,url,isMainFrame) => {
    if (isMainFrame) checkNewPage();
  });
  for (const event of ['will-navigate','will-redirect']) {
    popup.webContents.on(event, (navigation,url) => {
      if (!allowSignIn(url)) navigation.preventDefault();
    });
  }
  popup.webContents.setWindowOpenHandler(({url}) => allowSignIn(url)
    ? {action:'allow',overrideBrowserWindowOptions:{
      parent:popup,autoHideMenuBar:true,
      webPreferences:{partition:splicePartition,sandbox:true,contextIsolation:true,nodeIntegration:false}
    }}
    : {action:'deny'});
  popup.loadURL(signInUrl).catch(error => {
    if (!popup.isDestroyed() && !String(error.message).includes('ERR_ABORTED')) {
      loadingError = 'Não foi possível abrir o login do Splice. Tente novamente.';
      popup.close();
    }
  });
  return new Promise((resolve,reject) => {
    popup.once('closed', () => {
      clearTimeout(poll);
      clearTimeout(loginPoll);
      clearTimeout(deadline);
      accountCheck++;
      signInWindow = undefined;
      const shown = signInReady;
      signInReady = false;
      if (loadingError) reject(new Error(loadingError));
      else resolve(shown || confirmedLogin ? refreshAccount(confirmedLogin) : null);
    });
  });
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance',restoreWindow);

  app.whenReady().then(async () => {
    app.setAppUserModelId('BetterSplice.Desktop');
    catalogSession = session.fromPartition(splicePartition);
    const settingsPath = app.isPackaged ? path.join(app.getPath('userData'),'settings.json') : undefined;
    let dragDirectory = path.join(app.getPath('userData'),'drag-previews');
    try { await fs.rm(dragDirectory,{recursive:true,force:true}); }
    catch (error) {
      console.error('Limpeza de prévias temporárias:',error.message);
      dragDirectory = undefined;
    }
    const dragMark = nativeImage.createFromPath(path.join(__dirname,'assets','better-splice.png')).resize({width:16,height:16});
    const dragIcon = nativeImage.createFromBuffer(dragMark.toPNG(),{scaleFactor:1});
    backend = await startServer({catalogFetch:catalogSession.fetch.bind(catalogSession),settingsPath,dragDirectory});
    window = new BrowserWindow({
      title: 'Better Splice',
      icon: appIcon,
      titleBarStyle: 'hidden',
      width: 1340,
      height: 920,
      minWidth: 690,
      minHeight: 560,
      backgroundColor: '#10151a',
      show: false,
      webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, preload: path.join(__dirname, 'preload.cjs') }
    });
    try {
      tray = new Tray(appIcon);
      tray.setToolTip('Better Splice');
      tray.setContextMenu(Menu.buildFromTemplate([
        {label:'Abrir Better Splice',click:restoreWindow},
        {type:'separator'},
        {label:'Sair',click:() => app.quit()}
      ]));
      tray.on('click',restoreWindow);
    } catch (error) {
      console.error('Bandeja do Better Splice:',error.message);
    }
    window.on('close',event => {
      if (quitting || !tray || tray.isDestroyed()) return;
      event.preventDefault();
      if (signInWindow && !signInWindow.isDestroyed()) signInWindow.hide();
      window.webContents.send('pause-window-audio');
      window.hide();
    });
    window.on('session-end',() => { quitting = true; });
    ipcMain.handle('choose-download-folder', async event => {
      if (event.sender !== window?.webContents || event.senderFrame !== window.webContents.mainFrame) return null;
      const result = await dialog.showOpenDialog(window, {
        title: 'Escolher pasta de downloads',
        defaultPath: await backend.folder(),
        properties: ['openDirectory', 'createDirectory']
      });
      return result.canceled || !result.filePaths[0] ? null : backend.setFolder(result.filePaths[0]);
    });
    for (const [channel,action] of [
      ['open-splice-sign-in',openSpliceSignIn],
      ['cancel-splice-sign-in',() => { if (!signInReady) signInWindow?.close(); }],
      ['refresh-splice-access',() => refreshAccount()],
      ['update-state',() => updater.state()],
      ['start-update',() => updater.start()],
      ['window-command',(event,command) => {
        if (command === 'minimize') window.minimize();
        if (command === 'close') window.close();
        if (command === 'toggle-maximize') {
          if (window.isFullScreen()) window.setFullScreen(false);
          else if (window.isMaximized()) window.unmaximize();
          else window.maximize();
        }
        return window.isMaximized() || window.isFullScreen();
      }],
      ['reveal-download',async (event,id) => shell.showItemInFolder(await backend.historyFile(id))],
      ['prepare-preview-drag',async (event,id) => Boolean(await backend.prepareDragPreview(id))],
      ['start-preview-drag',(event,id) => {
        const file = backend.dragPreviewFile(id);
        if (!file || dragIcon.isEmpty()) return false;
        event.sender.startDrag({file,icon:dragIcon});
        return true;
      }],
      ['open-download-folder',async () => {
        const directory = await backend.folder();
        await fs.mkdir(directory,{recursive:true});
        const error = await shell.openPath(directory);
        if (error) throw new Error(error);
      }],
      ['should-show-welcome',async () => {
        try { await fs.access(welcomeFile()); return false; }
        catch (error) { if (error.code === 'ENOENT') return true; throw error; }
      }],
      ['dismiss-welcome',() => fs.writeFile(welcomeFile(),'1')]
    ]) {
      ipcMain.handle(channel,(event,...args) => {
        if (event.sender !== window?.webContents || event.senderFrame !== window.webContents.mainFrame) return null;
        return action(event,...args);
      });
    }
    window.removeMenu();
    for (const event of ['maximize','unmaximize','enter-full-screen','leave-full-screen']) {
      window.on(event,() => window.webContents.send('window-maximized',window.isMaximized() || window.isFullScreen()));
    }
    window.webContents.on('before-input-event', (event, input) => {
      if (input.type !== 'keyDown' || input.isAutoRepeat) return;
      if (input.key === 'F11' || (input.key === 'Escape' && window.isFullScreen())) {
        event.preventDefault();
        window.setFullScreen(!window.isFullScreen());
      }
    });
    window.webContents.on('will-navigate', (event, url) => {
      if (new URL(url).origin !== backend.url) event.preventDefault();
    });
    window.webContents.setWindowOpenHandler(({ url }) => {
      const target = new URL(url);
      if (target.origin === 'https://splice.com' && target.pathname.startsWith('/sounds/')) {
        shell.openExternal(target.href).catch(console.error);
      }
      return { action: 'deny' };
    });
    window.once('closed', () => { window = undefined; });
    updater = createUpdater(() => window);
    await window.loadURL(backend.url + '/');
    if (window) {
      window.show();
      window.maximize();
    }
  }).catch(error => {
    dialog.showErrorBox('Better Splice', 'Não foi possível abrir o app. ' + error.message);
    app.quit();
  });

  app.on('window-all-closed', () => app.quit());
  app.on('before-quit', () => {
    quitting = true;
    if (tray && !tray.isDestroyed()) tray.destroy();
    updater?.close();
    backend?.close();
  });
}
