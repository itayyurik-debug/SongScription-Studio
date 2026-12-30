const {app,BrowserWindow,Menu,dialog,session,shell}=require('electron');
const fs=require('node:fs');
const path=require('node:path');
const origin=process.env.STUDIO_ORIGIN;
if(!/^http:\/\/127\.0\.0\.1:\d+$/.test(origin))throw Error('Start SongScription Studio from its executable.');
app.setName('SongScription Studio');
app.setAppUserModelId('studio.songscription.windows');
const check=process.env.STUDIO_CHECK;
const report=value=>fs.writeFileSync(path.join(app.getPath('userData'),'window-check.json'),JSON.stringify(value));
let studio;
app.whenReady().then(async()=>{
  Menu.setApplicationMenu(null);
  session.defaultSession.setPermissionRequestHandler((_contents,_permission,respond)=>respond(false));
  studio=new BrowserWindow({
    title:app.name,icon:process.env.STUDIO_ICON,width:1260,height:850,minWidth:360,minHeight:320,
    show:false,backgroundColor:'#0b0e14',autoHideMenuBar:true,
    webPreferences:{sandbox:true,nodeIntegration:false,contextIsolation:true,webSecurity:true,backgroundThrottling:!check}
  });
  const wc=studio.webContents;
  wc.setWindowOpenHandler(({url})=>{
    if(/^https:\/\/(open\.spotify\.com|www\.youtube\.com)\//.test(url))void shell.openExternal(url);
    return {action:'deny'};
  });
  wc.on('will-navigate',(event,url)=>{if(!url.startsWith(origin+'/'))event.preventDefault()});
  session.defaultSession.on('will-download',(event,item,source)=>{
    if(source!==wc || !wc.getURL().startsWith(origin+'/') ||
       ![origin+'/', 'blob:'+origin+'/'].some(prefix=>item.getURL().startsWith(prefix))){
      event.preventDefault();return;
    }
    item.setSaveDialogOptions({title:'Save export',defaultPath:path.join(app.getPath('downloads'),path.basename(item.getFilename()))});
  });
  studio.on('closed',()=>{studio=null;app.quit()});
  if(!check)studio.once('ready-to-show',()=>studio.show());
  await studio.loadURL(origin+'/');
  if(check){
    const mp3=fs.readFileSync(check).toString('base64');
    const result=await wc.executeJavaScript('('+checkWindow.toString()+')('+JSON.stringify(mp3)+')',true);
    report(result);app.quit();
  }
}).catch(error=>{
  if(check)report({error:String(error)});
  else dialog.showErrorBox(app.name,String(error));
  app.quit();
});

// A packaged integration check uses the normal file picker handler and audio decoder.
async function checkWindow(mp3){
  const wait=async fn=>{
    for(let i=0;i<600;i++){
      const value=fn();if(value)return value;
      await new Promise(resolve=>setTimeout(resolve,150));
    }
    throw Error('Timed out '+document.body.innerText.slice(0,220));
  };
  const button=label=>[...document.querySelectorAll('button')].find(b=>b.innerText.includes(label));
  (await wait(()=>button('Exact'))).click();
  const input=await wait(()=>document.querySelector('input[type=file]'));
  const transfer=new DataTransfer();
  transfer.items.add(new File([Uint8Array.from(atob(mp3),c=>c.charCodeAt(0))],'check.mp3',{type:'audio/mpeg'}));
  input.files=transfer.files;
  input.dispatchEvent(new Event('change',{bubbles:true}));
  (await wait(()=>button('Start transcription'))).click();
  await wait(()=>document.querySelector('.score-system svg'));
  (await wait(()=>document.querySelector('button[aria-label=Play]'))).click();
  await wait(()=>Number(document.querySelector('input[aria-label=Position]')?.value)>.7);
  return {score:document.querySelector('.studio small').innerText,
    complete:button('Sheet music').getAttribute('aria-pressed'),playing:true};
}
