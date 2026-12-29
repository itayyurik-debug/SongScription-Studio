export const isAndroidStudio = navigator.userAgent.includes('SongStudioAndroid');

export const androidStudio = (window as Window & {
  SongStudioAndroid?: {
    saveFile(name:string,mime:string,base64:string):void;
    print(html:string):void;
  };
}).SongStudioAndroid;
