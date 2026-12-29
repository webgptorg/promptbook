using System;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.ServiceProcess;
using System.Text;
using System.Threading;

// One SCM service owns one project. Promptbook, not SCM, supervises the agenda.
internal sealed class PromptbookService : ServiceBase
{
    private readonly string node, entry, project;
    private Process host;
    private readonly ManualResetEvent ready = new ManualResetEvent(false);
    private volatile bool stopping;

    private PromptbookService(string name, string node, string entry, string project)
    {
        ServiceName = name;
        this.node = node;
        this.entry = entry;
        this.project = project;
        CanStop = true;
        CanShutdown = true;
        AutoLog = true;
    }

    // Windows CreateProcess argument quoting, including trailing backslashes.
    internal static string Quote(string value)
    {
        StringBuilder result = new StringBuilder("\"");
        int slashes = 0;
        foreach (char c in value)
        {
            if (c == '\\') { slashes++; continue; }
            if (c == '"') result.Append('\\', slashes * 2 + 1);
            else result.Append('\\', slashes);
            result.Append(c);
            slashes = 0;
        }
        result.Append('\\', slashes * 2);
        return result.Append('"').ToString();
    }

    private ProcessStartInfo Command(string command)
    {
        var info = new ProcessStartInfo(node, Quote(entry) + " " + command +
            " --non-interactive --raw --path " + Quote(project));
        info.WorkingDirectory = project;
        info.UseShellExecute = false;
        info.CreateNoWindow = true;
        info.RedirectStandardOutput = true;
        info.RedirectStandardError = true;
        info.EnvironmentVariables["PTBK_WINDOWS_SERVICE"] = ServiceName;
        return info;
    }

    protected override void OnStart(string[] args)
    {
        // The entire process tree belongs to this service. If the bridge crashes or
        // SCM terminates it, Windows releases the job and ends only its descendants.
        ServiceJob.AttachCurrentProcess();
        RequestAdditionalTime(90000);
        host = new Process { StartInfo = Command("start --resume-service") };
        host.OutputDataReceived += delegate(object sender, DataReceivedEventArgs e) {
            if (e.Data == "PTBK_WINDOWS_SERVICE_READY") ready.Set();
        };
        // Do not copy console output into the Windows event log: private engine logs
        // already contain diagnostics and may include project-specific information.
        host.ErrorDataReceived += delegate { };
        if (!host.Start()) throw new InvalidOperationException("Could not start the pinned Promptbook executable.");
        host.BeginOutputReadLine();
        host.BeginErrorReadLine();
        DateTime deadline = DateTime.UtcNow.AddSeconds(80);
        while (!ready.WaitOne(250))
        {
            if (host.HasExited || DateTime.UtcNow >= deadline)
                throw new InvalidOperationException("Promptbook did not establish service ownership. Inspect its private service logs.");
        }
        if (host.HasExited)
            throw new InvalidOperationException("Promptbook exited before it became available.");
        ThreadPool.QueueUserWorkItem(delegate {
            host.WaitForExit();
            if (stopping) return;
            // Deliberate stop/panic is a clean exit, not an instruction to restart.
            ExitCode = host.ExitCode == 0 ? 0 : 1;
            try { Stop(); }
            catch { Environment.Exit(1); }
        });
    }

    private void StopEngine(int timeoutMs)
    {
        stopping = true;
        if (host == null || host.HasExited) return;
        // Run under the same OS identity, using the existing authenticated/verified
        // force-stop path. Never taskkill by image name or stop an unrelated PID.
        using (var stop = new Process { StartInfo = Command("stop --force") })
        {
            stop.OutputDataReceived += delegate { };
            stop.ErrorDataReceived += delegate { };
            if (!stop.Start()) throw new InvalidOperationException("Could not request Promptbook stop.");
            stop.BeginOutputReadLine();
            stop.BeginErrorReadLine();
            if (!stop.WaitForExit(timeoutMs) || stop.ExitCode != 0)
                throw new InvalidOperationException("Promptbook stop was not confirmed; inspect its private service logs.");
        }
        if (!host.WaitForExit(15000))
            throw new InvalidOperationException("The Promptbook supervisor did not end.");
    }

    protected override void OnStop()
    {
        RequestAdditionalTime(90000);
        StopEngine(65000);
    }

    protected override void OnShutdown()
    {
        // Shutdown deadlines vary by host. If forced to end, existing recovery treats
        // the missing clean termination conservatively. Never restart work here.
        try { StopEngine(5000); }
        catch { ExitCode = 1; }
    }

    public static void Main(string[] args)
    {
        if (args.Length != 4) throw new ArgumentException("Expected service name, Node executable, engine entry and project path.");
        ServiceBase.Run(new PromptbookService(args[0], args[1], args[2], args[3]));
    }
}

// Native Windows job scope; no global process enumeration or termination. Keep the
// non-inheritable handle open until the service process exits.
internal static class ServiceJob
{
    private const uint KillOnJobClose = 0x00002000;
    private const int ExtendedLimitInformation = 9;
    private static IntPtr job;

    [StructLayout(LayoutKind.Sequential)]
    private struct BasicLimit
    {
        public long PerProcessUserTimeLimit, PerJobUserTimeLimit;
        public uint LimitFlags;
        public UIntPtr MinimumWorkingSetSize, MaximumWorkingSetSize;
        public uint ActiveProcessLimit;
        public UIntPtr Affinity;
        public uint PriorityClass, SchedulingClass;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct IoCounters
    {
        public ulong ReadOperationCount, WriteOperationCount, OtherOperationCount;
        public ulong ReadTransferCount, WriteTransferCount, OtherTransferCount;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct ExtendedLimit
    {
        public BasicLimit BasicLimitInformation;
        public IoCounters IoInfo;
        public UIntPtr ProcessMemoryLimit, JobMemoryLimit, PeakProcessMemoryUsed, PeakJobMemoryUsed;
    }

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern IntPtr CreateJobObject(IntPtr attributes, string name);
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool SetInformationJobObject(IntPtr handle, int informationClass, ref ExtendedLimit information, uint length);
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool AssignProcessToJobObject(IntPtr handle, IntPtr process);
    [DllImport("kernel32.dll")]
    private static extern IntPtr GetCurrentProcess();
    [DllImport("kernel32.dll")]
    private static extern bool CloseHandle(IntPtr handle);

    internal static void AttachCurrentProcess()
    {
        if (job != IntPtr.Zero) throw new InvalidOperationException("Service job already established.");
        IntPtr handle = CreateJobObject(IntPtr.Zero, null);
        if (handle == IntPtr.Zero) throw new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error());
        var limits = new ExtendedLimit();
        limits.BasicLimitInformation.LimitFlags = KillOnJobClose;
        if (!SetInformationJobObject(handle, ExtendedLimitInformation, ref limits, (uint)Marshal.SizeOf(typeof(ExtendedLimit))) ||
            !AssignProcessToJobObject(handle, GetCurrentProcess()))
        {
            int error = Marshal.GetLastWin32Error();
            CloseHandle(handle);
            throw new System.ComponentModel.Win32Exception(error, "Could not isolate the Promptbook service process tree.");
        }
        job = handle;
    }
}
