# Ensure Integrated Power Broker is running on 127.0.0.1:37241
$ErrorActionPreference = "SilentlyContinue"
$port = 37241
$alive = $false
$legacyWarning = $null

try {
    $req = [System.Net.WebRequest]::Create("http://127.0.0.1:$port/health")
    $req.Timeout = 800
    $resp = $req.GetResponse()
    if ($resp.StatusCode -eq 200) {
        $alive = $true
        $reader = New-Object System.IO.StreamReader($resp.GetResponseStream())
        $body = $reader.ReadToEnd()
        $reader.Close()
        $health = $body | ConvertFrom-Json
        if (-not $health -or $health.service -ne "integrated-power-broker" -or [int]$health.schemaVersion -lt 2) {
            $runningVer = if ($health.brokerVersion) { $health.brokerVersion } else { "legacy" }
            $runningSchema = if ($null -ne $health.schemaVersion) { [int]$health.schemaVersion } else { 0 }
            $legacyWarning = @{
                warning = "incompatible_legacy_broker"
                port = $port
                runningVersion = $runningVer
                runningSchemaVersion = $runningSchema
            } | ConvertTo-Json -Compress
        }
    }
    $resp.Close()
} catch {
    $alive = $false
}

if (-not $alive) {
    $candidates = @(
        (Split-Path -Parent $PSScriptRoot),
        "D:\Workspace\Integrated POWER\packages\control-center",
        "D:\Workspace\integrated-power-control-center"
    )
    $ipccDir = $candidates | Where-Object { Test-Path (Join-Path $_ "broker-server.js") } | Select-Object -First 1
    if (-not $ipccDir) { $ipccDir = "D:\Workspace\Integrated POWER\packages\control-center" }
    $brokerScript = Join-Path $ipccDir "broker-server.js"
    $nodeExe = "node.exe"
    $nodeCmd = (Get-Command "node.exe" -ErrorAction SilentlyContinue).Source
    if (-not $nodeCmd) { $nodeCmd = "C:\Program Files\nodejs\node.exe" }
    $cmdLine = "`"$nodeCmd`" `"$brokerScript`""

    $launcherType = @"
using System;
using System.Runtime.InteropServices;

public static class IntegratedPowerWindowlessLauncher {
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    public struct STARTUPINFO {
        public int cb;
        public string lpReserved;
        public string lpDesktop;
        public string lpTitle;
        public int dwX;
        public int dwY;
        public int dwXSize;
        public int dwYSize;
        public int dwXCountChars;
        public int dwYCountChars;
        public int dwFillAttribute;
        public int dwFlags;
        public short wShowWindow;
        public short cbReserved2;
        public IntPtr lpReserved2;
        public IntPtr hStdInput;
        public IntPtr hStdOutput;
        public IntPtr hStdError;
    }

    [StructLayout(LayoutKind.Sequential)]
    public struct PROCESS_INFORMATION {
        public IntPtr hProcess;
        public IntPtr hThread;
        public int dwProcessId;
        public int dwThreadId;
    }

    [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    private static extern bool CreateProcessW(
        string lpApplicationName,
        string lpCommandLine,
        IntPtr lpProcessAttributes,
        IntPtr lpThreadAttributes,
        bool bInheritHandles,
        uint dwCreationFlags,
        IntPtr lpEnvironment,
        string lpCurrentDirectory,
        ref STARTUPINFO lpStartupInfo,
        out PROCESS_INFORMATION lpProcessInformation);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool CloseHandle(IntPtr hObject);

    public static bool StartWindowless(string cmdLine, string workDir) {
        STARTUPINFO si = new STARTUPINFO();
        si.cb = Marshal.SizeOf(typeof(STARTUPINFO));
        si.dwFlags = 0x00000001; // STARTF_USESHOWWINDOW
        si.wShowWindow = 0; // SW_HIDE
        PROCESS_INFORMATION pi;
        const uint CREATE_NO_WINDOW = 0x08000000u;
        const uint CREATE_NEW_PROCESS_GROUP = 0x00000200u;
        const uint CREATE_BREAKAWAY_FROM_JOB = 0x01000000u;

        bool ok = CreateProcessW(
            null,
            cmdLine,
            IntPtr.Zero,
            IntPtr.Zero,
            false,
            CREATE_NO_WINDOW | CREATE_NEW_PROCESS_GROUP | CREATE_BREAKAWAY_FROM_JOB,
            IntPtr.Zero,
            workDir,
            ref si,
            out pi);

        if (!ok && Marshal.GetLastWin32Error() == 5) {
            ok = CreateProcessW(
                null,
                cmdLine,
                IntPtr.Zero,
                IntPtr.Zero,
                false,
                CREATE_NO_WINDOW | CREATE_NEW_PROCESS_GROUP,
                IntPtr.Zero,
                workDir,
                ref si,
                out pi);
        }

        if (ok) {
            if (pi.hThread != IntPtr.Zero) CloseHandle(pi.hThread);
            if (pi.hProcess != IntPtr.Zero) CloseHandle(pi.hProcess);
        }
        return ok;
    }
}
"@
    try {
        Add-Type -TypeDefinition $launcherType -ErrorAction Stop | Out-Null
    } catch {}
    try {
        [IntegratedPowerWindowlessLauncher]::StartWindowless($cmdLine, $ipccDir) | Out-Null
    } catch {
        $psi = New-Object System.Diagnostics.ProcessStartInfo
        $psi.FileName = $nodeCmd
        $psi.Arguments = "`"$brokerScript`""
        $psi.WorkingDirectory = $ipccDir
        $psi.CreateNoWindow = $true
        $psi.UseShellExecute = $false
        [System.Diagnostics.Process]::Start($psi) | Out-Null
    }

    for ($i = 0; $i -lt 10; $i++) {
        Start-Sleep -Milliseconds 300
        try {
            $req = [System.Net.WebRequest]::Create("http://127.0.0.1:$port/health")
            $req.Timeout = 500
            $resp = $req.GetResponse()
            if ($resp.StatusCode -eq 200) {
                $resp.Close()
                break
            }
            $resp.Close()
        } catch {}
    }
}

if ($legacyWarning) {
    Write-Output $legacyWarning
} else {
    Write-Output "{}"
}
