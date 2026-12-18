import type { DesktopOperation, NativeCommand } from "../backend.ts";
import { encode } from "./common.ts";

const script = String.raw`
ObjC.import("AppKit")
ObjC.import("CoreGraphics")
ObjC.import("ApplicationServices")
function run(){
  var bytes=$.NSData.alloc.initWithBase64EncodedStringOptions(payload,0)
  var a=JSON.parse(ObjC.unwrap($.NSString.alloc.initWithDataEncoding(bytes,$.NSUTF8StringEncoding)))
  var se=Application("System Events"), host=Application.currentApplication()
  host.includeStandardAdditions=true
  var front=se.applicationProcesses.whose({frontmost:true})[0]
  var name=front.name()
  if(a.privateModeApp && a.type!=="focus_app" && name.toLowerCase()!==a.privateModeApp.toLowerCase())throw Error("foreground")
  var frame=$.NSScreen.screens.objectAtIndex(0).frame
  var r={activeApp:name,activeWindow:"",screenResolution:{width:frame.size.width,height:frame.size.height}}
  try{r.activeWindow=front.windows[0].name().slice(0,800)}catch(e){}
  function mouse(event,x,y,button){
    var ev=$.CGEventCreateMouseEvent(null,event,$.CGPointMake(x,y),button)
    $.CGEventPost(0,ev)
  }
  if(a.type==="observe"||a.type==="list_apps"){
    r.windows=[]
    var apps=se.applicationProcesses.whose({backgroundOnly:false})()
    for(var i=0;i<apps.length&&r.windows.length<64;i++){
      try{
        var titles=apps[i].windows.name()
        if(!titles.length)titles=[""]
        for(var j=0;j<titles.length&&r.windows.length<64;j++)r.windows.push({app:apps[i].name(),title:String(titles[j]).slice(0,800)})
      }catch(e){}
    }
  }
  switch(a.type){
    case "probe":
      if(!$.AXIsProcessTrusted()||!$.CGPreflightScreenCaptureAccess())throw Error("desktop permissions")
      break
    case "observe":
      if(!a.privateModeApp){
        var width=a.maxWidth||1280
        var command='set -eu; d=$(mktemp -d); trap \'rm -rf -- "$d"\' EXIT; /usr/sbin/screencapture -x -m -t jpg "$d/s.jpg"; /usr/bin/sips -Z '+width+' "$d/s.jpg" >/dev/null; if [ "$(wc -c < "$d/s.jpg")" -le 1572864 ]; then /usr/bin/base64 -i "$d/s.jpg"; fi'
        var pixels=host.doShellScript(command).replace(/\s/g,"")
        if(pixels){r.screenshotBase64=pixels;r.screenshotMimeType="image/jpeg"}
      }
      if(a.includeAccessibility){
        var nodes=[front.windows[0]],lines=[]
        for(var k=0;k<nodes.length&&k<100;k++){
          try{
            var node=nodes[k]
            if(node.subrole()!=="AXSecureTextField")lines.push((node.role()+" "+node.name()).slice(0,240))
            nodes=nodes.concat(node.uiElements().slice(0,100-nodes.length))
          }catch(e){}
        }
        r.accessibility=lines.join("\n")
      }
      break
    case "focus_app":
      var target=se.applicationProcesses.byName(a.app)
      target.frontmost=true
      r.activeApp=target.name()
      r.activeWindow=""
      break
    case "click":
      var b=a.button==="right"?1:a.button==="middle"?2:0
      var down=[1,3,25][b]
      for(var n=1;n<=(a.clicks||1);n++){
        for(var e=down;e<=down+1;e++){
          var evt=$.CGEventCreateMouseEvent(null,e,$.CGPointMake(a.x,a.y),b)
          $.CGEventSetIntegerValueField(evt,1,n)
          $.CGEventPost(0,evt)
        }
      }
      break
    case "move":mouse(5,a.x,a.y,0);break
    case "drag":
      mouse(1,a.fromX,a.fromY,0)
      try{for(var t=1;t<=12;t++){mouse(6,a.fromX+(a.toX-a.fromX)*t/12,a.fromY+(a.toY-a.fromY)*t/12,0);delay(0.012)}}
      finally{mouse(2,a.toX,a.toY,0)}
      break
    case "scroll":
      mouse(5,a.x,a.y,0)
      $.CGEventPost(0,$.CGEventCreateScrollWheelEvent2(null,1,2,-a.deltaY,-a.deltaX,0))
      break
    case "type":se.keystroke(a.text);break
    case "keypress":
      var map={command:"command down",cmd:"command down",meta:"command down",super:"command down",control:"control down",ctrl:"control down",shift:"shift down",option:"option down",alt:"option down"}
      var codes={enter:36,return:36,tab:48,space:49,delete:117,backspace:51,escape:53,esc:53,left:123,right:124,down:125,up:126,f1:122,f2:120,f3:99,f4:118,f5:96,f6:97,f7:98,f8:100,f9:101,f10:109,f11:103,f12:111}
      var key=a.keys.pop().toLowerCase()
      var modifiers=a.keys.map(function(m){if(!map[m.toLowerCase()])throw Error("modifier");return map[m.toLowerCase()]})
      if(key.length===1)se.keystroke(key,{using:modifiers})
      else if(typeof codes[key]==="number")se.keyCode(codes[key],{using:modifiers})
      else throw Error("key")
      break
  }
  return JSON.stringify(r)
}
`;
export function macosCommand(action: DesktopOperation, app?: string): NativeCommand {
  return {
    shell: "sh",
    command:
      "/usr/bin/osascript -l JavaScript - <<'T3CUA'\nvar payload='" +
      encode(action, app) +
      "'\n" +
      script +
      "\nT3CUA",
  };
}
