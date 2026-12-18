import type { DesktopOperation, NativeCommand } from "../backend.ts";
import { encode } from "./common.ts";

const windows = String.raw`
Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;
public static class Desktop {
    [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
    [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
    [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern int GetWindowText(IntPtr h,StringBuilder s,int n);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h,out int pid);
    delegate bool Callback(IntPtr h,IntPtr arg);
    [DllImport("user32.dll")] static extern bool EnumWindows(Callback cb,IntPtr arg);
    public static string App(IntPtr h) {
        int pid; GetWindowThreadProcessId(h,out pid);
        try { using(var p=Process.GetProcessById(pid)) return p.ProcessName; } catch { return ""; }
    }
    public static string Title(IntPtr h) {
        var title=new StringBuilder(800); GetWindowText(h,title,800); return title.ToString();
    }
    public static IntPtr[] Windows() {
        var all=new List<IntPtr>();
        EnumWindows(delegate(IntPtr h, IntPtr arg) {
            if(IsWindowVisible(h) && Title(h).Length>0) all.Add(h);
            return all.Count<64;
        },IntPtr.Zero);
        return all.ToArray();
    }
    [DllImport("user32.dll")] public static extern bool SetCursorPos(int x,int y);
    [StructLayout(LayoutKind.Sequential)] struct Mouse {public int x,y,data,flags,time; public UIntPtr extra;}
    [StructLayout(LayoutKind.Sequential)] struct Keyboard {public ushort key,scan; public int flags,time; public UIntPtr extra;}
    [StructLayout(LayoutKind.Explicit)] struct Payload {
        [FieldOffset(0)] public Mouse mouse;
        [FieldOffset(0)] public Keyboard keyboard;
    }
    [StructLayout(LayoutKind.Sequential)] struct Input {public int type;public Payload payload;}
    [DllImport("user32.dll")] static extern uint SendInput(uint count,Input[] input,int size);
    static void Send(Input i){if(SendInput(1,new[]{i},Marshal.SizeOf(typeof(Input)))!=1)throw new InvalidOperationException();}
    public static void Button(int flags,int data){
        var i=new Input(); i.payload.mouse.flags=flags;i.payload.mouse.data=data;Send(i);
    }
    public static void Key(ushort key,ushort scan,int flags){
        var i=new Input(); i.type=1;i.payload.keyboard.key=key;i.payload.keyboard.scan=scan;i.payload.keyboard.flags=flags;Send(i);
    }
    public static void TypeText(string value){foreach(char c in value){Key(0,c,4);Key(0,c,6);}}
}
'@
[void][Desktop]::SetProcessDPIAware()
$bounds=[Windows.Forms.Screen]::PrimaryScreen.Bounds
$h=[Desktop]::GetForegroundWindow()
$app=[Desktop]::App($h)
if($a.privateModeApp -and $a.type -ne 'focus_app' -and $app -ne $a.privateModeApp){exit 73}
$r=@{screenResolution=@{width=$bounds.Width;height=$bounds.Height};activeWindow=[Desktop]::Title($h);activeApp=$app}
function Move-Pointer($x,$y){ if(![Desktop]::SetCursorPos($x,$y)){throw 'cursor'} }
`;

const capture = String.raw`
if(!$a.privateModeApp){
  $w=[Math]::Min($bounds.Width,$(if($a.maxWidth){[int]$a.maxWidth}else{1280}))
  $source=[Drawing.Bitmap]::new($bounds.Width,$bounds.Height)
  $g=[Drawing.Graphics]::FromImage($source)
  try{$g.CopyFromScreen($bounds.Location,[Drawing.Point]::Empty,$bounds.Size)}finally{$g.Dispose()}
  do{
    $height=[Math]::Max(1,[int]($bounds.Height*$w/$bounds.Width))
    $scaled=[Drawing.Bitmap]::new($source,$w,$height)
    $stream=[IO.MemoryStream]::new()
    try{
      $scaled.Save($stream,[Drawing.Imaging.ImageFormat]::Jpeg)
      if($stream.Length -le 1572864){
        $r.screenshotBase64=[Convert]::ToBase64String($stream.ToArray())
        $r.screenshotMimeType='image/jpeg'
        break
      }
    }finally{$stream.Dispose();$scaled.Dispose()}
    $w=[int]($w/2)
  }while($w -ge 128)
  $source.Dispose()
}
if($a.includeAccessibility -and $h -ne [IntPtr]::Zero){
  Add-Type -AssemblyName UIAutomationClient,UIAutomationTypes
  $walker=[Windows.Automation.TreeWalker]::ControlViewWalker
  $nodes=[Collections.Queue]::new()
  $nodes.Enqueue([Windows.Automation.AutomationElement]::FromHandle($h))
  $lines=for($i=0;$i -lt 100 -and $nodes.Count;$i++){
    $node=$nodes.Dequeue()
    try{
      $info=$node.Current
      if(!$info.IsPassword){
        $line=$info.ControlType.ProgrammaticName+' '+$info.Name
        $line.Substring(0,[Math]::Min($line.Length,240))
      }
      $child=$walker.GetFirstChild($node)
      while($child -and $nodes.Count -lt 100){$nodes.Enqueue($child);$child=$walker.GetNextSibling($child)}
    }catch{continue}
  }
  $r.accessibility=$lines -join [Environment]::NewLine
}
`;
const operations = {
  probe: "if(![Environment]::UserInteractive -or $h -eq [IntPtr]::Zero){exit 72}",
  foreground: "",
  list_apps:
    "$r.windows=@(foreach($window in [Desktop]::Windows()){@{app=[Desktop]::App($window);title=[Desktop]::Title($window)}})",
  focus_app: `$target=[Desktop]::Windows() | Where-Object {[Desktop]::App($_) -eq $a.app} | Select-Object -First 1
if(!$target -or ![Desktop]::SetForegroundWindow($target)){exit 74}
$r.activeApp=[Desktop]::App($target)
$r.activeWindow=[Desktop]::Title($target)`,
  move: "Move-Pointer $a.x $a.y",
  click: `Move-Pointer $a.x $a.y
$flags=switch($a.button){'right'{8} 'middle'{32} default{2}}
for($i=0;$i -lt [Math]::Max(1,[int]$a.clicks);$i++){[Desktop]::Button($flags,0);[Desktop]::Button(2*$flags,0)}`,
  drag: `Move-Pointer $a.fromX $a.fromY
[Desktop]::Button(2,0)
try{for($i=1;$i -le 12;$i++){Move-Pointer ($a.fromX+($a.toX-$a.fromX)*$i/12) ($a.fromY+($a.toY-$a.fromY)*$i/12);Start-Sleep -Milliseconds 12}}finally{[Desktop]::Button(4,0)}`,
  scroll: `Move-Pointer $a.x $a.y
if($a.deltaY){[Desktop]::Button(2048,(-120*$a.deltaY))}
if($a.deltaX){[Desktop]::Button(4096,(120*$a.deltaX))}`,
  type: "[Desktop]::TypeText($a.text)",
  keypress: `$aliases=@{Control='ControlKey';Ctrl='ControlKey';Alt='Menu';Shift='ShiftKey';Meta='LWin';Super='LWin';Command='LWin';Del='Delete';Esc='Escape'}
$keys=@(foreach($k in $a.keys){
  $name=if($aliases.ContainsKey($k)){$aliases[$k]}elseif($k -match '^[0-9]$'){'D'+$k}else{$k}
  [int][Enum]::Parse([Windows.Forms.Keys],$name,$true)
})
$count=0
try{foreach($key in $keys){[Desktop]::Key($key,0,0);$count++}}finally{while($count){$count--;[Desktop]::Key($keys[$count],0,2)}}`,
};
// The endpoint PowerShell launcher encodes this script once as UTF-16LE -EncodedCommand.
export function windowsCommand(action: DesktopOperation, app?: string): NativeCommand {
  const data = encode(action, app);
  const operation =
    action.type === "observe" ? operations.list_apps + "\n" + capture : operations[action.type];
  return {
    shell: "powershell",
    command: `$ErrorActionPreference='Stop'
[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)
Add-Type -AssemblyName System.Drawing,System.Windows.Forms
$a=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${data}')) | ConvertFrom-Json
${windows}
${operation}
$r | ConvertTo-Json -Compress -Depth 5`,
  };
}
