# Taojin shop browsers - distinct taskbar icons (prototype). ASCII only: PS 5.1 reads BOM-less files as ANSI.
# Per shop window: own AppUserModelID (separate taskbar button) + colored numbered icon.
# Icon handles belong to this process; icons revert when it exits, so it must keep running.
# Also tags our own tool browsers (.temu-manager/userData/taojin|doubao) with "tao" / "dou" icons.
# Installed for autostart by scripts/install-shop-icons-autostart.ps1 (single instance via mutex).
param(
  [string]$StateDir = (Join-Path $env:USERPROFILE '.temu-manager\shop-icons'),
  [int]$IntervalSec = 3,
  [int]$RunSeconds = 0,
  [string]$LogFile = ''
)
$ErrorActionPreference = 'Stop'
$UserDataRoot = Join-Path $env:USERPROFILE '.temu-manage-client\userData'
New-Item -ItemType Directory -Force -Path $StateDir | Out-Null

if ($LogFile -and (Test-Path $LogFile) -and ((Get-Item $LogFile).Length -gt 1MB)) { Remove-Item $LogFile -Force }
function Log([string]$s) {
  if ($LogFile) { Add-Content -Path $LogFile -Value $s -Encoding UTF8 } else { Write-Output $s }
}

# single instance: a second copy exits immediately
$mutex = New-Object System.Threading.Mutex($false, 'Local\TemuShopTaskbarIcons')
$owned = $false
try { $owned = $mutex.WaitOne(0) } catch [System.Threading.AbandonedMutexException] { $owned = $true }
if (-not $owned) { Log ('{0:yyyy-MM-dd HH:mm:ss} already running, exit' -f (Get-Date)); exit 0 }

Add-Type -ReferencedAssemblies System.Drawing -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.Drawing.Text;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;

public static class ShopTaskbar {
  delegate bool EnumProc(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc cb, IntPtr l);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] static extern IntPtr GetWindow(IntPtr h, uint cmd);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr h, StringBuilder sb, int n);
  [DllImport("user32.dll")] static extern IntPtr SendMessage(IntPtr h, uint m, IntPtr w, IntPtr l);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern IntPtr LoadImage(IntPtr hinst, string name, uint type, int cx, int cy, uint flags);
  [DllImport("user32.dll")] static extern int GetSystemMetrics(int i);
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("shell32.dll")] static extern int SHGetPropertyStoreForWindow(IntPtr h, ref Guid iid, [MarshalAs(UnmanagedType.Interface)] out IPropertyStore ps);
  [DllImport("ole32.dll")] static extern int PropVariantClear(ref PROPVARIANT pv);

  [ComImport, Guid("886D8EEB-8CF2-4446-8D02-CDBA1DBDCF99"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IPropertyStore {
    void GetCount(out uint c);
    void GetAt(uint i, out PROPERTYKEY k);
    void GetValue(ref PROPERTYKEY k, out PROPVARIANT v);
    void SetValue(ref PROPERTYKEY k, ref PROPVARIANT v);
    void Commit();
  }
  [StructLayout(LayoutKind.Sequential, Pack = 4)]
  struct PROPERTYKEY { public Guid fmtid; public uint pid; public PROPERTYKEY(Guid g, uint p) { fmtid = g; pid = p; } }
  [StructLayout(LayoutKind.Explicit, Size = 24)]
  struct PROPVARIANT { [FieldOffset(0)] public ushort vt; [FieldOffset(8)] public IntPtr p; }

  static readonly Guid AUM = new Guid("9F4C2855-9F79-4B39-A8D0-E1D42DE1D5F3");
  const uint WM_SETICON = 0x80, WM_GETICON = 0x7F, IMAGE_ICON = 1, LR_LOADFROMFILE = 0x10;
  static readonly Dictionary<string, IntPtr[]> iconCache = new Dictionary<string, IntPtr[]>();

  public static IntPtr[] ListWindows(uint pid) {
    var list = new List<IntPtr>();
    EnumWindows(delegate(IntPtr h, IntPtr l) {
      uint p; GetWindowThreadProcessId(h, out p);
      if (p != pid || !IsWindowVisible(h) || GetWindow(h, 4) != IntPtr.Zero) return true;
      var sb = new StringBuilder(64); GetClassName(h, sb, 64);
      if (sb.ToString() == "Chrome_WidgetWin_1") list.Add(h);
      return true;
    }, IntPtr.Zero);
    return list.ToArray();
  }

  static string GetStr(IPropertyStore ps, uint id) {
    var k = new PROPERTYKEY(AUM, id); PROPVARIANT v; ps.GetValue(ref k, out v);
    string s = (v.vt == 31 && v.p != IntPtr.Zero) ? Marshal.PtrToStringUni(v.p) : null;
    PropVariantClear(ref v); return s;
  }
  static void SetStr(IPropertyStore ps, uint id, string s) {
    var k = new PROPERTYKEY(AUM, id); var v = new PROPVARIANT(); v.vt = 31; v.p = Marshal.StringToCoTaskMemUni(s);
    try { ps.SetValue(ref k, ref v); } finally { PropVariantClear(ref v); }
  }
  static void SetBool(IPropertyStore ps, uint id, bool b) {
    var k = new PROPERTYKEY(AUM, id); var v = new PROPVARIANT(); v.vt = 11; v.p = b ? new IntPtr(0xFFFF) : IntPtr.Zero;
    ps.SetValue(ref k, ref v);
  }

  static IntPtr[] LoadIcons(string path) {
    IntPtr[] r; if (iconCache.TryGetValue(path, out r)) return r;
    r = new IntPtr[] {
      LoadImage(IntPtr.Zero, path, IMAGE_ICON, GetSystemMetrics(49), GetSystemMetrics(50), LR_LOADFROMFILE),
      LoadImage(IntPtr.Zero, path, IMAGE_ICON, GetSystemMetrics(11), GetSystemMetrics(12), LR_LOADFROMFILE) };
    iconCache[path] = r; return r;
  }

  // returns "ok" = unchanged; "appid" / "+icon" = changed this pass
  public static string Apply(IntPtr hwnd, string appId, string icoPath) {
    Guid iid = typeof(IPropertyStore).GUID; IPropertyStore ps;
    int hr = SHGetPropertyStoreForWindow(hwnd, ref iid, out ps);
    if (hr != 0) return "propstore hr=0x" + hr.ToString("X8");
    string result = "ok";
    try {
      if (GetStr(ps, 5) != appId) { SetBool(ps, 9, true); SetStr(ps, 5, appId); ps.Commit(); result = "appid"; }
    } catch (Exception e) { result = "appid-err " + e.Message; }
    finally { Marshal.ReleaseComObject(ps); }
    IntPtr[] ic = LoadIcons(icoPath);
    if (ic[0] == IntPtr.Zero || ic[1] == IntPtr.Zero) return result + " loadicon-failed";
    IntPtr cur = SendMessage(hwnd, WM_GETICON, (IntPtr)1, IntPtr.Zero);
    if (cur != ic[1]) {
      SendMessage(hwnd, WM_SETICON, (IntPtr)0, ic[0]);
      SendMessage(hwnd, WM_SETICON, (IntPtr)1, ic[1]);
      result += "+icon";
    }
    return result;
  }

  static GraphicsPath RoundRect(RectangleF r, float rad) {
    var p = new GraphicsPath(); float d = rad * 2;
    p.AddArc(r.X, r.Y, d, d, 180, 90); p.AddArc(r.Right - d, r.Y, d, d, 270, 90);
    p.AddArc(r.Right - d, r.Bottom - d, d, d, 0, 90); p.AddArc(r.X, r.Bottom - d, d, d, 90, 90);
    p.CloseFigure(); return p;
  }

  public static void MakeIco(string path, string text, string html, bool circle, string fontName) {
    int[] sizes = { 16, 20, 24, 32, 40, 48, 64, 96, 128, 256 };
    var pngs = new List<byte[]>();
    Color c = ColorTranslator.FromHtml(html);
    foreach (int s in sizes) {
      using (var bmp = new Bitmap(s, s, PixelFormat.Format32bppArgb))
      using (var g = Graphics.FromImage(bmp)) {
        g.SmoothingMode = SmoothingMode.AntiAlias;
        g.TextRenderingHint = TextRenderingHint.AntiAliasGridFit;
        g.Clear(Color.Transparent);
        float pad = Math.Max(0.5f, s * 0.03f);
        using (var br = new SolidBrush(c)) {
          if (circle) g.FillEllipse(br, pad, pad, s - 2 * pad, s - 2 * pad);
          else using (var gp = RoundRect(new RectangleF(pad, pad, s - 2 * pad, s - 2 * pad), s * 0.22f)) g.FillPath(br, gp);
        }
        // Shrink by text length for BOTH shapes. circle used to be a fixed 0.60,
        // so a two-char badge (e.g. dou+digit) overflowed and got clipped.
        float fs = text.Length > 1 ? s * (circle ? 0.42f : 0.58f) : s * (circle ? 0.60f : 0.78f);
        using (var f = new Font(fontName, fs, FontStyle.Bold, GraphicsUnit.Pixel))
        using (var sf = new StringFormat { Alignment = StringAlignment.Center, LineAlignment = StringAlignment.Center })
          g.DrawString(text, f, Brushes.White, new RectangleF(0, s * 0.03f, s, s), sf);
        using (var ms = new MemoryStream()) { bmp.Save(ms, ImageFormat.Png); pngs.Add(ms.ToArray()); }
      }
    }
    using (var fsw = new FileStream(path, FileMode.Create))
    using (var w = new BinaryWriter(fsw)) {
      w.Write((short)0); w.Write((short)1); w.Write((short)sizes.Length);
      int off = 6 + 16 * sizes.Length;
      for (int i = 0; i < sizes.Length; i++) {
        int s = sizes[i]; byte b = (byte)(s >= 256 ? 0 : s);
        w.Write(b); w.Write(b); w.Write((byte)0); w.Write((byte)0);
        w.Write((short)1); w.Write((short)32); w.Write(pngs[i].Length); w.Write(off);
        off += pngs[i].Length;
      }
      foreach (var p in pngs) w.Write(p);
    }
  }
}
'@

[ShopTaskbar]::SetProcessDPIAware() | Out-Null
$palette = @('#E53935', '#1E88E5', '#43A047', '#FB8C00', '#8E24AA', '#00ACC1', '#6D4C41', '#D81B60', '#3949AB', '#7CB342')
$mapFile = Join-Path $StateDir 'map.json'
$map = @{}
if (Test-Path $mapFile) { (Get-Content $mapFile -Raw | ConvertFrom-Json).psobject.Properties | ForEach-Object { $map[$_.Name] = [int]$_.Value } }

function Sync-Map {
  $changed = $false
  Get-ChildItem $UserDataRoot -Directory | Where-Object { $_.Name -match '^\d{12,}$' } | Sort-Object Name | ForEach-Object {
    if (-not $map.ContainsKey($_.Name)) {
      $n = 1; while ($map.Values -contains $n) { $n++ }
      $map[$_.Name] = $n; $changed = $true
    }
  }
  if ($changed) { $map | ConvertTo-Json | Set-Content $mapFile -Encoding UTF8 }
}
function Get-Ico([string]$id) {
  $n = $map[$id]; $ico = Join-Path $StateDir ("shop-$n.ico")
  if (-not (Test-Path $ico)) { [ShopTaskbar]::MakeIco($ico, [string]$n, $palette[($n - 1) % $palette.Count], $false, 'Arial') }
  return $ico
}
# Our own tool browsers: taojin = "tao" char U+6DD8, doubao = "dou" char U+8C46 (kept ASCII via [char])
# doubao / doubao2 = the two account windows. Same glyph + account digit + different
# colors: with a bare glyph both windows looked identical in the taskbar.
$tools = @{
  'taojin'  = @{ Text = ([string][char]0x6DD8);        Color = '#212121' }
  'doubao'  = @{ Text = ([string][char]0x8C46 + '1');  Color = '#4527A0' }
  'doubao2' = @{ Text = ([string][char]0x8C46 + '2');  Color = '#00838F' }
}
function Get-ToolIco([string]$name) {
  # tool2-: the old single-char icons already exist on disk and Get-ToolIco skips
  # regeneration when the file is present, so bump the name to force a redraw.
  $ico = Join-Path $StateDir ("tool2-$name.ico")
  if (-not (Test-Path $ico)) { [ShopTaskbar]::MakeIco($ico, $tools[$name].Text, $tools[$name].Color, $true, 'Microsoft YaHei') }
  return $ico
}

$re = 'temu-manage-client\\userData\\(\d{12,})'
# doubao\d* : account 2 lives in userData/doubao2. The old pattern demanded a
# non-word char right after "doubao", so doubao2 matched nothing, got `continue`,
# and kept the plain Chromium icon (that's why the two windows looked unrelated).
$reTool = '\.temu-manager[\\/]userData[\\/](taojin|doubao\d*)(?![\w-])'
$deadline = if ($RunSeconds -gt 0) { (Get-Date).AddSeconds($RunSeconds) } else { [datetime]::MaxValue }
Sync-Map
Log ('{0:yyyy-MM-dd HH:mm:ss} start, map: ' -f (Get-Date) + (($map.GetEnumerator() | Sort-Object Value | ForEach-Object { "#$($_.Value)=$($_.Key)" }) -join ', '))
while ((Get-Date) -lt $deadline) {
  try {
    Sync-Map
    $procs = Get-CimInstance Win32_Process -Filter "Name='chrome.exe'" | Where-Object { $_.CommandLine -notmatch '--type=' }
    foreach ($p in $procs) {
      $cl = [string]$p.CommandLine
      if ($cl -match $re) {
        $id = $Matches[1]
        if (-not $map.ContainsKey($id)) { continue }
        $ico = Get-Ico $id; $appId = "TemuShop.$id"; $tag = '#' + $map[$id]
      } elseif ($cl -match $reTool) {
        $name = $Matches[1].ToLower()
        $ico = Get-ToolIco $name; $appId = "TemuTool.$name"; $tag = $name
      } else { continue }
      foreach ($h in [ShopTaskbar]::ListWindows([uint32]$p.ProcessId)) {
        $r = [ShopTaskbar]::Apply($h, $appId, $ico)
        if ($r -ne 'ok') { Log ('{0:yyyy-MM-dd HH:mm:ss} {1} pid={2} hwnd={3} {4}' -f (Get-Date), $tag, $p.ProcessId, $h, $r) }
      }
    }
  } catch { Log ('{0:yyyy-MM-dd HH:mm:ss} error: {1}' -f (Get-Date), $_.Exception.Message) }
  Start-Sleep -Seconds $IntervalSec
}
