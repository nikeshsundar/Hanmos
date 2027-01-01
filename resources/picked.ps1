# Says which files are selected in the window in front, and puts files where
# Ctrl+V finds them.
#
# Hanmos starts this when it starts itself and keeps it running. Each line it
# reads is a request, and each line it writes the answer: the id, a tab, and JSON.
#
#   1 0                    the paths selected in the window in front, or null if
#                          File Explorer would not say. Or in the window with this handle.
#   2 copies               how often the clipboard has changed, and whether what is
#                          there asked to be kept out of lists of copied things.
#   3 paste <base64>       a JSON array of paths to put on the clipboard. True if it did.
#
# It never reads what is on the clipboard, and changes nothing else.

# Hanmos itself. Its own windows are looked past.
param([uint32]$Skip = 0)

$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding $false
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Text;

public static class HanmosWindows
{
    [ComImport, Guid("6D5140C1-7436-11CE-8034-00AA006009FA"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IServiceProvider {
        [PreserveSig] int QueryService(ref Guid service, ref Guid what, [MarshalAs(UnmanagedType.IUnknown)] out object found);
    }
    [ComImport, Guid("00000114-0000-0000-C000-000000000046"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IOleWindow {
        [PreserveSig] int GetWindow(out IntPtr window);
    }
    [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] public static extern uint GetClipboardSequenceNumber();
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern uint RegisterClipboardFormat(string name);
    [DllImport("user32.dll")] static extern bool IsClipboardFormatAvailable(uint format);

    // Password managers and private windows leave one of these beside what they copy.
    public static bool IsSecret() {
        return IsClipboardFormatAvailable(RegisterClipboardFormat("ExcludeClipboardContentFromMonitorProcessing"))
            || IsClipboardFormatAvailable(RegisterClipboardFormat("CanIncludeInClipboardHistory"));
    }

    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr window, StringBuilder name, int size);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern IntPtr FindWindowEx(IntPtr parent, IntPtr after, string kind, string title);

    [DllImport("user32.dll")] static extern IntPtr GetTopWindow(IntPtr parent);
    [DllImport("user32.dll")] static extern IntPtr GetWindow(IntPtr window, uint which);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr window);
    [DllImport("user32.dll")] static extern bool IsIconic(IntPtr window);
    [DllImport("user32.dll")] static extern int GetWindowLong(IntPtr window, int index);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr window, out uint process);
    [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr window, int what, out int value, int size);

    const uint NEXT = 2;
    const int EXSTYLE = -20, TOOLWINDOW = 0x80, NOACTIVATE = 0x08000000, CLOAKED = 14;

    static bool IsDesktop(string kind) { return kind == "Progman" || kind == "WorkerW"; }

    // The taskbar, the clock's icons, or a window nobody can see. Clicking the
    // Hanmos icon puts one of these in front of what the person is working in.
    static bool IsInTheWay(IntPtr window, uint skip) {
        if (window == IntPtr.Zero || !IsWindowVisible(window) || IsIconic(window)) return true;
        uint process;
        GetWindowThreadProcessId(window, out process);
        if (skip != 0 && process == skip) return true;
        switch (Kind(window)) {
            case "Shell_TrayWnd": case "Shell_SecondaryTrayWnd": case "NotifyIconOverflowWindow":
            case "TopLevelWindowForOverflowXamlIsland": case "XamlExplorerHostIslandWindow": case "#32768":
                return true;
        }
        return false;
    }

    // The given window, or the first one below it that somebody works in.
    public static IntPtr Working(IntPtr window, uint skip) {
        if (!IsInTheWay(window, skip)) return window;
        for (IntPtr one = GetTopWindow(IntPtr.Zero); one != IntPtr.Zero; one = GetWindow(one, NEXT)) {
            if (IsInTheWay(one, skip)) continue;
            if (IsDesktop(Kind(one))) return one;
            if ((GetWindowLong(one, EXSTYLE) & (TOOLWINDOW | NOACTIVATE)) != 0) continue;
            int cloaked;
            if (DwmGetWindowAttribute(one, CLOAKED, out cloaked, 4) == 0 && cloaked != 0) continue;
            return one;
        }
        return IntPtr.Zero;
    }

    public static string Kind(IntPtr window) {
        StringBuilder name = new StringBuilder(100);
        GetClassName(window, name, name.Capacity);
        return name.ToString();
    }

    // Every tab says it is the whole window. Only the one in front is what the
    // person sees, and Windows keeps that one first.
    public static bool IsTabInFront(object tab, IntPtr window) {
        IntPtr front = FindWindowEx(window, IntPtr.Zero, "ShellTabWindowClass", null);
        if (front == IntPtr.Zero) return true;
        IServiceProvider provider = tab as IServiceProvider;
        if (provider == null) return true;
        Guid browser = new Guid("4C96BE40-915C-11CF-99D3-00AA004AE837");
        Guid ole = new Guid("00000114-0000-0000-C000-000000000046");
        object found;
        if (provider.QueryService(ref browser, ref ole, out found) != 0) return true;
        IntPtr own;
        return ((IOleWindow)found).GetWindow(out own) != 0 || own == front;
    }
}
'@
$shell = New-Object -ComObject Shell.Application

function Get-Picked([IntPtr]$window) {
  if ($window -eq [IntPtr]::Zero) { $window = [HanmosWindows]::GetForegroundWindow() }
  $window = [HanmosWindows]::Working($window, $Skip)
  $view = $null
  switch ([HanmosWindows]::Kind($window)) {
    'CabinetWClass' {
      foreach ($tab in $shell.Windows()) {
        if ($null -ne $tab -and [IntPtr]$tab.HWND -eq $window -and [HanmosWindows]::IsTabInFront($tab, $window)) { $view = $tab; break }
      }
    }
    { $_ -in 'Progman', 'WorkerW' } {
      $handle = 0
      # 8 is the desktop, 1 asks for something that can be talked to.
      $view = $shell.Windows().FindWindowSW(0, $null, 8, [ref]$handle, 1)
    }
  }
  if ($null -eq $view) { return }
  foreach ($item in $view.Document.SelectedItems()) { if ($item.IsFileSystem) { $item.Path } }
}

# As files for a folder or a mail, and if it is one picture, as a picture for a letter or a chat.
function Set-Paste([string[]]$paths) {
  $files = New-Object System.Collections.Specialized.StringCollection
  $files.AddRange($paths)
  $data = New-Object System.Windows.Forms.DataObject
  $data.SetFileDropList($files)
  $picture = $null
  if ($paths.Count -eq 1 -and $paths[0] -match '\.(jpe?g|png|gif)$') {
    try {
      $picture = [System.Drawing.Image]::FromFile($paths[0])
      # Phones save it as the camera lay and write down which way is up.
      if ($picture.PropertyIdList -contains 0x112) {
        $turn = @{ 2 = 'RotateNoneFlipX'; 3 = 'Rotate180FlipNone'; 4 = 'Rotate180FlipX'; 5 = 'Rotate90FlipX'; 6 = 'Rotate90FlipNone'; 7 = 'Rotate270FlipX'; 8 = 'Rotate270FlipNone' }[[int]$picture.GetPropertyItem(0x112).Value[0]]
        if ($turn) { $picture.RotateFlip($turn) }
      }
      $data.SetImage($picture)
    } catch {
      # Not one this can read, or too big. It can still be pasted as a file.
      [Console]::Error.WriteLine("$_")
    }
  }
  try {
    # It stays when Hanmos closes. Another program may be looking at the clipboard just now.
    [System.Windows.Forms.Clipboard]::SetDataObject($data, $true, 10, 100)
    # Windows has a word to say to whoever puts something there. This script waits for
    # its next line and would not hear it, and then File Explorer offers no Paste.
    [System.Windows.Forms.Application]::DoEvents()
  } finally {
    if ($null -ne $picture) { $picture.Dispose() }
  }
}

function Get-Answer([string]$what, [string]$with) {
  switch ($what) {
    'copies' { return ConvertTo-Json -Compress -InputObject @([HanmosWindows]::GetClipboardSequenceNumber(), [HanmosWindows]::IsSecret()) }
    'paste' {
      Set-Paste @([System.Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($with)) | ConvertFrom-Json | ForEach-Object { $_ })
      return 'true'
    }
  }
  return ConvertTo-Json -Compress -InputObject @(Get-Picked ([IntPtr][long]$what))
}

[Console]::Out.WriteLine('ready')
# After saying so: these take a moment, and are not needed to pick something up.
Add-Type -AssemblyName System.Windows.Forms, System.Drawing
while ($null -ne ($line = [Console]::In.ReadLine())) {
  $id, $what, $with = $line.Trim() -split ' '
  if (-not $id) { continue }
  try { $answer = Get-Answer $what $with } catch { $answer = 'null'; [Console]::Error.WriteLine("$_ $($_.ScriptStackTrace)") }
  [Console]::Out.WriteLine("$id`t$answer")
}
