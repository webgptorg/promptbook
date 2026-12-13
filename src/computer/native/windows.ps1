# Engine-owned native desktop helper. JSON lines are the only stdout output.
# Captures and clipboard values stay in memory and are returned only on request.
$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = [System.Text.UTF8Encoding]::new($false)
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
$source = @'
using System;
using System.Collections.Generic;
using System.Collections.Concurrent;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using System.Windows.Forms;

/** One user-session helper; the engine coordinates ownership across projects. */
public static class PromptbookDesktop
{
    private const uint InputMouse = 0, InputKeyboard = 1;
    private const uint MoveFlag = 0x0001, AbsoluteFlag = 0x8000, VirtualDeskFlag = 0x4000;
    private const uint KeyUpFlag = 0x0002, UnicodeFlag = 0x0004;
    private static readonly UIntPtr OwnInput = new UIntPtr(0x5054424b);
    private static readonly BlockingCollection<ProtocolItem> Output = new BlockingCollection<ProtocolItem>();
    private static Thread OutputThread;
    private static readonly JavaScriptSerializer Json = new JavaScriptSerializer { MaxJsonLength = 16777216 };
    private static readonly SemaphoreSlim Serial = new SemaphoreSlim(1, 1);
    private static readonly HashSet<ushort> HeldKeys = new HashSet<ushort>();
    private static readonly HashSet<string> HeldButtons = new HashSet<string>();
    private static Overlay Bar;
    private static CursorHalo Pointer;
    private static Label Caption, Detail;
    private static CapsuleButton PauseButton, StopButton;
    private static ToolTip CapsuleTooltip;
    private static string TooltipText;
    private static long StopConfirmationUntil;
    private static uint CapsuleDpi;
    private static Rectangle LastWorkArea;
    private static System.Windows.Forms.Timer HealthTimer;
    private static IntPtr MouseHook, KeyboardHook;
    private static HookProc MouseCallback = MouseEvent, KeyboardCallback = KeyboardEvent;
    private static volatile int Generation, ObservationGeneration;
    private static long LastHuman, LastHumanEvent;
    private static volatile bool HumanPaused, ManualPaused, Stopped, Closing, DesktopLost;
    private static Task<object> PendingAccessibility, PendingClipboard;
    private static volatile string IndicatorState = "idle";
    private static string Project = "Promptbook", Agent = "", Topology = "", ExpectedContext = "";

    /** Shared colors for the visible capsule and the click-through pointer marker. */
    private static readonly Color Surface = Color.FromArgb(25, 30, 40);
    private static readonly Color Outline = Color.FromArgb(67, 76, 91);
    private static readonly Color MainText = Color.FromArgb(244, 247, 252);
    private static readonly Color SecondaryText = Color.FromArgb(188, 198, 211);
    private static readonly Color ActiveTint = Color.FromArgb(107, 193, 252);
    private static readonly Color PausedTint = Color.FromArgb(246, 191, 107);
    private static readonly Color StopTint = Color.FromArgb(255, 151, 148);

    /** FIFO protocol queue keeps JSON serialization and stdout backpressure away from native input hooks. */
    private sealed class ProtocolItem
    {
        public readonly object Value;
        public readonly ManualResetEventSlim Flushed;
        public ProtocolItem(object value, ManualResetEventSlim flushed) { Value = value; Flushed = flushed; }
    }

    /** A rounded frame that leaves the user's foreground window and keyboard focus untouched. */
    private sealed class Overlay : Form
    {
        private Color statusColor = SecondaryText;

        public Overlay()
        {
            AutoScaleMode = AutoScaleMode.None;
            FormBorderStyle = FormBorderStyle.None;
            SetStyle(ControlStyles.OptimizedDoubleBuffer | ControlStyles.ResizeRedraw, true);
        }

        public void SetStatusColor(Color color)
        {
            if (statusColor == color) return;
            statusColor = color;
            Invalidate();
        }

        protected override bool ShowWithoutActivation { get { return true; } }
        protected override CreateParams CreateParams
        {
            get { CreateParams p = base.CreateParams; p.ExStyle |= 0x08000000 | 0x00000080; return p; }
        }

        protected override void WndProc(ref Message message)
        {
            if (message.Msg == 0x0021) { message.Result = new IntPtr(3); return; } // WM_MOUSEACTIVATE / MA_NOACTIVATE
            base.WndProc(ref message);
        }

        protected override void OnSizeChanged(EventArgs e)
        {
            base.OnSizeChanged(e);
            if (ClientSize.Width < 2 || ClientSize.Height < 2) return;
            using (GraphicsPath path = RoundedPath(ClientRectangle, ClientSize.Height * 0.26f)) Region = new Region(path);
        }

        protected override void OnPaint(PaintEventArgs e)
        {
            base.OnPaint(e);
            float scale = ClientSize.Height / 54f;
            e.Graphics.SmoothingMode = SmoothingMode.AntiAlias;
            using (GraphicsPath path = RoundedPath(new RectangleF(0.5f, 0.5f, ClientSize.Width - 1f, ClientSize.Height - 1f), 14 * scale))
            using (Pen outline = new Pen(Outline, Math.Max(1f, scale))) e.Graphics.DrawPath(outline, path);
            using (SolidBrush dot = new SolidBrush(statusColor)) e.Graphics.FillEllipse(dot, 12 * scale, 16 * scale, 7 * scale, 7 * scale);
        }
    }

    /** Draw discrete rounded actions while retaining native button hit testing and accessibility. */
    private sealed class CapsuleButton : Button
    {
        private readonly bool stop;
        private bool hot, pressed;

        public CapsuleButton(bool stop)
        {
            this.stop = stop;
            TabStop = false;
            UseVisualStyleBackColor = false;
            FlatStyle = FlatStyle.Flat;
            SetStyle(ControlStyles.OptimizedDoubleBuffer | ControlStyles.ResizeRedraw, true);
        }

        protected override void OnMouseEnter(EventArgs e) { base.OnMouseEnter(e); hot = true; Invalidate(); }
        protected override void OnMouseLeave(EventArgs e) { base.OnMouseLeave(e); hot = pressed = false; Invalidate(); }
        protected override void OnMouseDown(MouseEventArgs e) { base.OnMouseDown(e); pressed = e.Button == MouseButtons.Left; Invalidate(); }
        protected override void OnMouseUp(MouseEventArgs e) { base.OnMouseUp(e); pressed = false; Invalidate(); }

        protected override void OnPaint(PaintEventArgs e)
        {
            float scale = Height / 30f;
            e.Graphics.Clear(Surface);
            e.Graphics.SmoothingMode = SmoothingMode.AntiAlias;
            Color fill = !Enabled ? Surface : pressed && hot ? Color.FromArgb(60, 69, 84) : hot ? Color.FromArgb(46, 55, 69) : Color.FromArgb(37, 44, 56);
            using (GraphicsPath path = RoundedPath(new RectangleF(0.5f, 0.5f, Width - 1f, Height - 1f), 7 * scale))
            using (SolidBrush brush = new SolidBrush(fill))
            using (Pen border = new Pen(Outline, Math.Max(1f, scale)))
            {
                e.Graphics.FillPath(brush, path);
                e.Graphics.DrawPath(border, path);
            }
            Color text = !Enabled ? SecondaryText : stop ? StopTint : MainText;
            TextRenderer.DrawText(e.Graphics, Text, Font, ClientRectangle, text,
                TextFormatFlags.HorizontalCenter | TextFormatFlags.VerticalCenter | TextFormatFlags.SingleLine | TextFormatFlags.NoPrefix);
        }
    }

    /** Use the same curve proportions for the capsule and both action buttons. */
    private static GraphicsPath RoundedPath(RectangleF bounds, float radius)
    {
        float diameter = Math.Min(radius * 2, Math.Min(bounds.Width, bounds.Height));
        GraphicsPath path = new GraphicsPath();
        path.AddArc(bounds.Left, bounds.Top, diameter, diameter, 180, 90);
        path.AddArc(bounds.Right - diameter, bounds.Top, diameter, diameter, 270, 90);
        path.AddArc(bounds.Right - diameter, bounds.Bottom - diameter, diameter, diameter, 0, 90);
        path.AddArc(bounds.Left, bounds.Bottom - diameter, diameter, diameter, 90, 90);
        path.CloseFigure();
        return path;
    }

    /** Mark the real shared pointer, with a brief ripple only after a successful synthetic click. */
    private sealed class CursorHalo : Form
    {
        private const double PulseDurationMs = 300;
        private readonly System.Windows.Forms.Timer pulseTimer;
        private long pulseStarted;

        public CursorHalo()
        {
            SetStyle(ControlStyles.OptimizedDoubleBuffer | ControlStyles.ResizeRedraw, true);
            pulseTimer = new System.Windows.Forms.Timer { Interval = 16 };
            pulseTimer.Tick += delegate
            {
                if (PulseProgress() >= 1) CancelPulse();
                Invalidate();
            };
        }

        public void Pulse()
        {
            if (!Visible) return;
            pulseStarted = Stopwatch.GetTimestamp();
            pulseTimer.Start();
            Invalidate();
        }

        public void CancelPulse()
        {
            pulseStarted = 0;
            pulseTimer.Stop();
        }

        private double PulseProgress()
        {
            return pulseStarted == 0 ? 1 : (Stopwatch.GetTimestamp() - pulseStarted) * 1000.0 / Stopwatch.Frequency / PulseDurationMs;
        }

        protected override void Dispose(bool disposing)
        {
            if (disposing) pulseTimer.Dispose();
            base.Dispose(disposing);
        }

        protected override bool ShowWithoutActivation { get { return true; } }
        protected override CreateParams CreateParams
        {
            get { CreateParams p = base.CreateParams; p.ExStyle |= 0x08000000 | 0x00000080 | 0x00000020 | 0x00080000; return p; }
        }

        protected override void WndProc(ref Message message)
        {
            if (message.Msg == 0x0084) { message.Result = new IntPtr(-1); return; } // WM_NCHITTEST / HTTRANSPARENT
            base.WndProc(ref message);
        }

        protected override void OnPaint(PaintEventArgs e)
        {
            base.OnPaint(e);
            float scale = ClientSize.Width / 46f;
            float center = ClientSize.Width * 0.5f;
            e.Graphics.SmoothingMode = SmoothingMode.AntiAlias;
            const float ringRadius = 9f;
            using (Pen border = new Pen(Color.FromArgb(23, 40, 61), 3.2f * scale))
                DrawRing(e.Graphics, border, center, ringRadius * scale);
            using (Pen ring = new Pen(ActiveTint, 1.7f * scale))
                DrawRing(e.Graphics, ring, center, ringRadius * scale);
            double progress = PulseProgress();
            if (progress < 1)
            {
                float radius = (float)(11 + 10 * progress) * scale;
                using (Pen ripple = new Pen(Color.FromArgb((int)(210 * (1 - progress)), ActiveTint), 1.5f * scale))
                    DrawRing(e.Graphics, ripple, center, radius);
            }
        }

        private static void DrawRing(Graphics graphics, Pen pen, float center, float radius)
        {
            graphics.DrawEllipse(pen, center - radius, center - radius, radius * 2, radius * 2);
        }
    }

    [StructLayout(LayoutKind.Sequential)] private struct Point { public int X, Y; }
    [StructLayout(LayoutKind.Sequential)] private struct Rect { public int Left, Top, Right, Bottom; }
    [StructLayout(LayoutKind.Sequential)] private struct MouseHookData { public Point Point; public uint MouseData, Flags, Time; public UIntPtr ExtraInfo; }
    [StructLayout(LayoutKind.Sequential)] private struct KeyboardHookData { public uint VkCode, ScanCode, Flags, Time; public UIntPtr ExtraInfo; }
    [StructLayout(LayoutKind.Sequential)] private struct MouseInput { public int Dx, Dy; public uint MouseData, Flags, Time; public UIntPtr ExtraInfo; }
    [StructLayout(LayoutKind.Sequential)] private struct KeyboardInput { public ushort Vk, Scan; public uint Flags, Time; public UIntPtr ExtraInfo; }
    [StructLayout(LayoutKind.Explicit)] private struct InputUnion { [FieldOffset(0)] public MouseInput Mouse; [FieldOffset(0)] public KeyboardInput Keyboard; }
    [StructLayout(LayoutKind.Sequential)] private struct Input { public uint Type; public InputUnion Data; }
    private delegate IntPtr HookProc(int code, IntPtr message, IntPtr data);
    [DllImport("user32.dll", SetLastError = true)] private static extern uint SendInput(uint count, Input[] inputs, int size);
    [DllImport("user32.dll", SetLastError = true)] private static extern IntPtr SetWindowsHookEx(int id, HookProc callback, IntPtr module, uint threadId);
    [DllImport("user32.dll")] private static extern bool UnhookWindowsHookEx(IntPtr hook);
    [DllImport("user32.dll")] private static extern IntPtr CallNextHookEx(IntPtr hook, int code, IntPtr message, IntPtr data);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] private static extern IntPtr GetModuleHandle(string module);
    [DllImport("user32.dll")] private static extern bool GetCursorPos(out Point point);
    [DllImport("user32.dll")] private static extern bool SetProcessDPIAware();
    [DllImport("user32.dll")] private static extern uint GetDpiForWindow(IntPtr window);
    [DllImport("user32.dll")] private static extern bool SetProcessDpiAwarenessContext(IntPtr context);
    [DllImport("user32.dll")] private static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);
    [DllImport("user32.dll", SetLastError = true)] private static extern IntPtr OpenInputDesktop(uint flags, bool inherit, uint access);
    [DllImport("user32.dll")] private static extern bool SwitchDesktop(IntPtr desktop);
    [DllImport("user32.dll")] private static extern bool CloseDesktop(IntPtr desktop);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern bool GetUserObjectInformation(IntPtr obj, int index, StringBuilder info, uint length, out uint needed);
    [DllImport("user32.dll")] private static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern int GetWindowText(IntPtr window, StringBuilder text, int length);
    [DllImport("user32.dll")] private static extern uint GetWindowThreadProcessId(IntPtr window, out uint process);
    [DllImport("user32.dll")] private static extern bool GetWindowRect(IntPtr window, out Rect bounds);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern short VkKeyScan(char character);

    /** Start in the same interactive session as the engine, disarmed until selected. */
    public static void Run()
    {
        try { SetProcessDpiAwarenessContext(new IntPtr(-4)); } catch (EntryPointNotFoundException) { SetProcessDPIAware(); }
        try { SetThreadDpiAwarenessContext(new IntPtr(-4)); } catch (EntryPointNotFoundException) { }
        OutputThread = new Thread(WriteResponses) { IsBackground = true, Name = "ptbk-computer-stdout" };
        OutputThread.Start();
        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);
        Bar = new Overlay { Text = "Promptbook Computer Control", TopMost = true, ShowInTaskbar = false,
            StartPosition = FormStartPosition.Manual, Location = Screen.PrimaryScreen.WorkingArea.Location, BackColor = Surface, ForeColor = MainText };
        Caption = new Label { BackColor = Surface, ForeColor = MainText, UseMnemonic = false, AutoEllipsis = true, Text = "Promptbook",
            Font = new Font("Segoe UI", 9.5f, FontStyle.Bold), TextAlign = ContentAlignment.MiddleLeft };
        Detail = new Label { BackColor = Surface, ForeColor = SecondaryText, UseMnemonic = false, AutoEllipsis = true,
            Font = new Font("Segoe UI", 8f), TextAlign = ContentAlignment.MiddleLeft };
        PauseButton = new CapsuleButton(false) { Text = "Pause", Font = new Font("Segoe UI", 9f) };
        StopButton = new CapsuleButton(true) { Text = "Stop", Font = new Font("Segoe UI", 9f) };
        PauseButton.Click += delegate { if (ManualPaused && !Stopped) { try { Resume(true); } catch { Stop(true); } } else Pause(true); };
        StopButton.Click += delegate { Stop(true); };
        CapsuleTooltip = new ToolTip();
        Bar.Controls.Add(Caption); Bar.Controls.Add(Detail); Bar.Controls.Add(PauseButton); Bar.Controls.Add(StopButton);
        Color haloKey = Color.FromArgb(19, 21, 28);
        Pointer = new CursorHalo { FormBorderStyle = FormBorderStyle.None, ShowInTaskbar = false, TopMost = true,
            StartPosition = FormStartPosition.Manual, AutoScaleMode = AutoScaleMode.None, BackColor = haloKey, TransparencyKey = haloKey };
        PositionBar();
        Bar.FormClosing += delegate { Closing = true; ObservationGeneration++; CancelInputs(); Application.ExitThread(); };
        // Create a message target without showing a window; capability probes stay unobtrusive.
        if (Bar.Handle == IntPtr.Zero) throw new InvalidOperationException("Unable to create desktop helper message target.");
        try
        {
            IntPtr module = GetModuleHandle(null);
            MouseHook = SetWindowsHookEx(14, MouseCallback, module, 0);
            KeyboardHook = SetWindowsHookEx(13, KeyboardCallback, module, 0);
            if (MouseHook == IntPtr.Zero || KeyboardHook == IntPtr.Zero) throw new InvalidOperationException("Physical input monitoring is unavailable.");
        }
        catch { Stopped = true; Emit("unavailable", "Physical input monitoring is unavailable."); }
        Topology = CurrentTopology();
        HealthTimer = new System.Windows.Forms.Timer { Interval = 100 };
        HealthTimer.Tick += delegate { CheckHealth(); };
        HealthTimer.Start();
        Thread reader = new Thread(ReadCommands) { IsBackground = true, Name = "ptbk-computer-stdin" };
        reader.Start();
        try { Application.Run(); }
        finally
        {
            Closing = true;
            ObservationGeneration++;
            CancelInputs();
            if (HealthTimer != null) HealthTimer.Dispose();
            if (Pointer != null) Pointer.Dispose();
            if (CapsuleTooltip != null) CapsuleTooltip.Dispose();
            if (MouseHook != IntPtr.Zero) UnhookWindowsHookEx(MouseHook);
            if (KeyboardHook != IntPtr.Zero) UnhookWindowsHookEx(KeyboardHook);
            Output.CompleteAdding();
            if (OutputThread != null) OutputThread.Join(1000);
        }
    }

    /** Read complete requests off the GUI thread, then marshal to its STA context. */
    private static void ReadCommands()
    {
        try
        {
            string line;
            while (!Closing && (line = Console.ReadLine()) != null)
            {
                if (line.Length == 0) continue;
                Dictionary<string, object> request;
                try { request = new JavaScriptSerializer { MaxJsonLength = 16777216 }.Deserialize<Dictionary<string, object>>(line); }
                catch { Write(new { id = (object)null, error = "Invalid helper JSON request." }); continue; }
                if (request == null) continue;
                Dictionary<string, object> current = request;
                Bar.BeginInvoke((Action)(async delegate { await Handle(current); }));
            }
        }
        catch { }
        finally
        {
            if (!Closing && Bar != null && !Bar.IsDisposed)
            {
                try { Bar.BeginInvoke((Action)delegate { Closing = true; ObservationGeneration++; CancelInputs(); Bar.Close(); }); } catch { }
            }
        }
    }

    /** Priority stop/release requests can interrupt a smooth move already in progress. */
    private static async Task Handle(Dictionary<string, object> request)
    {
        object id = Value(request, "id");
        string op = Text(request, "op", "");
        bool locked = false;
        bool observation = op == "screenshot" || op == "accessibility" || op == "clipboardRead";
        int receivedGeneration = observation ? ObservationGeneration : Generation;
        try
        {
            object result;
            switch (op)
            {
                case "status": case "permissions": result = Status(); break;
                case "indicator":
                    string project = Short(Text(request, "project", "Promptbook"), 70);
                    string next = Text(request, "state", "idle");
                    if (next == "active" || next == "human-paused")
                        Agent = Short(Text(request, "agent", ""), 70).Replace('\r', ' ').Replace('\n', ' ').Replace('\t', ' ').Trim();
                    else if (project != Project || next == "idle" || next == "disabled") Agent = "";
                    Project = project;
                    if (next != "active" && next != IndicatorState) CancelInputs();
                    if (next != "active" && next != "human-paused" && next != IndicatorState) ObservationGeneration++;
                    if (next != "stopped") StopConfirmationUntil = 0;
                    else if (IndicatorState != "stopped") StopConfirmationUntil = Bar.Visible ? Now() + 1600 : 0;
                    IndicatorState = next;
                    if (next == "idle" || next == "disabled" || (next == "stopped" && Stopped && Now() >= StopConfirmationUntil)) Bar.Hide();
                    else if (!Bar.Visible) { PositionBar(); Bar.Show(); }
                    UpdateCaption();
                    result = new { visible = Bar.Visible, state = IndicatorState };
                    break;
                case "releaseInputs": CancelInputs(); result = new { released = true }; break;
                case "resume": Resume(); result = Status(); break;
                case "pause": Pause(); result = Status(); break;
                case "stop": Stop(); result = Status(); break;
                case "close":
                    Closing = true; ObservationGeneration++; CancelInputs(); WriteFlushed(new { id = id, result = new { closed = true } }); Bar.Close(); return;
                default:
                    await Serial.WaitAsync(); locked = true;
                    ExpectedContext = Text(request, "context", "");
                    RequireAllowed(receivedGeneration, observation);
                    result = await Execute(op, request, receivedGeneration);
                    break;
            }
            Write(new { id = id, result = result });
        }
        catch (Exception error)
        {
            // Never include command parameters, clipboard or typed content in diagnostics.
            CancelInputs();
            Write(new { id = id, error = error is InvalidOperationException || error is ArgumentException ? error.Message : "Native desktop operation failed." });
        }
        finally { if (locked) { ExpectedContext = ""; Serial.Release(); } }
    }

    /** Implement primitives without routing through a shell or application-specific automation. */
    private static async Task<object> Execute(string op, Dictionary<string, object> r, int generation)
    {
        switch (op)
        {
            case "screenshot":
                Rectangle screen = Screen.PrimaryScreen.Bounds;
                string screenshotContext = CurrentContext(), screenshotTopology = CurrentTopology();
                object screenshot = await Task.Run((Func<object>)delegate
                {
                    try { SetThreadDpiAwarenessContext(new IntPtr(-4)); } catch (EntryPointNotFoundException) { }
                    using (Bitmap image = new Bitmap(screen.Width, screen.Height, PixelFormat.Format32bppArgb))
                    {
                        using (Graphics graphics = Graphics.FromImage(image)) graphics.CopyFromScreen(screen.Left, screen.Top, 0, 0, image.Size, CopyPixelOperation.SourceCopy);
                        using (MemoryStream bytes = new MemoryStream())
                        {
                            image.Save(bytes, ImageFormat.Png);
                            return new { data = Convert.ToBase64String(bytes.ToArray()), mimeType = "image/png", width = screen.Width, height = screen.Height, topology = screenshotTopology, context = screenshotContext };
                        }
                    }
                });
                RequireAllowed(generation, true);
                return screenshot;
            case "move": await Move(r, generation, null); return new { moved = true };
            case "drag":
                string dragButton = ButtonName(r);
                MouseButton(dragButton, true);
                try { await Move(r, generation, dragButton); }
                finally { if (HeldButtons.Contains(dragButton)) MouseButton(dragButton, false); }
                return new { dragged = true };
            case "click":
                if (r.ContainsKey("x") || r.ContainsKey("y")) await Move(r, generation, null);
                string button = ButtonName(r); int count = Integer(r, "count", 1, 1, 2);
                for (int i = 0; i < count; i++)
                {
                    RequireAllowed(generation, false); MouseButton(button, true);
                    try { await Task.Delay(35); RequireAllowed(generation, false, false); }
                    finally { if (HeldButtons.Contains(button)) MouseButton(button, false); }
                    UpdatePointer();
                    Pointer.Pulse();
                    ExpectedContext = CurrentContext();
                    if (i + 1 < count) await Task.Delay(70);
                }
                return new { clicked = true, count = count };
            case "button": MouseButton(ButtonName(r), Bool(r, "isDown")); return new { changed = true };
            case "scroll":
                // Positive Y scrolls down; values use the native Windows wheel delta (120 per detent).
                int vertical = Integer(r, "deltaY", 0, -12000, 12000), horizontal = Integer(r, "deltaX", 0, -12000, 12000);
                if (vertical != 0) SendMouse(0, 0, unchecked((uint)(-vertical)), 0x0800);
                if (horizontal != 0) SendMouse(0, 0, unchecked((uint)horizontal), 0x1000);
                return new { scrolled = true };
            case "key":
                object value = Value(r, "keys"); object[] keys = value as object[];
                if (keys == null)
                {
                    System.Collections.ArrayList list = value as System.Collections.ArrayList;
                    if (list != null) keys = list.ToArray();
                }
                if (keys == null || keys.Length < 1 || keys.Length > 12) throw new ArgumentException("keys must contain 1 to 12 key names.");
                List<ushort> pressed = new List<ushort>();
                try
                {
                    foreach (object item in keys)
                    {
                        RequireAllowed(generation, false);
                        ushort code = KeyCode(Convert.ToString(item));
                        SendKey(code, true); pressed.Add(code);
                    }
                    await Task.Delay(30); RequireAllowed(generation, false, false);
                }
                finally { for (int i = pressed.Count - 1; i >= 0; i--) if (HeldKeys.Contains(pressed[i])) SendKey(pressed[i], false); }
                return new { pressed = true };
            case "type":
                string text = Text(r, "text", "");
                if (text.Length > 100000) throw new ArgumentException("Typed input exceeds the operation limit.");
                foreach (char character in text)
                {
                    RequireAllowed(generation, false);
                    SendUnicode(character, false); SendUnicode(character, true);
                    await Task.Delay(2);
                }
                return new { typed = true, length = text.Length };
            case "clipboardRead": return await ClipboardOperation(false, null, generation);
            case "clipboardWrite":
                string content = Text(r, "text", "");
                if (content.Length > 1000000) throw new ArgumentException("Clipboard text exceeds the operation limit.");
                return await ClipboardOperation(true, content, generation);
            case "accessibility":
                IntPtr foreground = GetForegroundWindow(); StringBuilder title = new StringBuilder(1024);
                GetWindowText(foreground, title, title.Capacity); uint process; GetWindowThreadProcessId(foreground, out process);
                Rect rect; GetWindowRect(foreground, out rect); string app = "";
                try { app = Process.GetProcessById((int)process).ProcessName; } catch { }
                if (PendingAccessibility != null && !PendingAccessibility.IsCompleted) throw new InvalidOperationException("The previous accessibility query is still awaiting its target application.");
                Task<object> treeTask = Task.Run((Func<object>)(delegate { return AccessibilityTree(foreground, generation); }));
                PendingAccessibility = treeTask;
                object tree = null;
                if (await Task.WhenAny(treeTask, Task.Delay(2000)) == treeTask)
                {
                    try { tree = await treeTask; } catch { }
                }
                RequireAllowed(generation, true);
                return new { application = app, title = title.ToString(), bounds = new { x = rect.Left, y = rect.Top, width = rect.Right - rect.Left, height = rect.Bottom - rect.Top }, tree = tree, scope = tree == null ? "foreground-window-metadata" : "foreground-accessibility-tree" };
            default: throw new ArgumentException("Unknown native desktop operation.");
        }
    }

    /** Keep unresponsive clipboard owners off the GUI thread, with one pending native call at most. */
    private static async Task<object> ClipboardOperation(bool write, string content, int generation)
    {
        if (PendingClipboard != null && !PendingClipboard.IsCompleted)
            throw new InvalidOperationException("The previous clipboard operation is still awaiting its owner; no additional clipboard operation was started.");
        TaskCompletionSource<object> completion = new TaskCompletionSource<object>(TaskCreationOptions.RunContinuationsAsynchronously);
        Task<object> pending = completion.Task;
        PendingClipboard = pending;
        Thread worker = new Thread(delegate()
        {
            try
            {
                // The worker may not start until after the engine/user revoked its original command.
                if (generation != (write ? Generation : ObservationGeneration) || Closing || Stopped || ManualPaused ||
                    (IndicatorState != "active" && (write || IndicatorState != "human-paused")) ||
                    (write && (HumanPaused || Now() - Interlocked.Read(ref LastHuman) < 5000)))
                    throw new InvalidOperationException("Clipboard operation interrupted before it started.");
                object result;
                if (write)
                {
                    if (content.Length == 0) Clipboard.Clear();
                    else Clipboard.SetDataObject(content, true, 0, 0);
                    result = new { written = true };
                }
                else result = new { text = Clipboard.ContainsText() ? Clipboard.GetText() : "" };
                completion.TrySetResult(result);
            }
            catch
            {
                // A native clipboard call cannot be safely aborted mid-call; do not expose its exception text.
                completion.TrySetException(new InvalidOperationException(write ?
                    "Native clipboard write failed; verify clipboard state before retrying." : "Native clipboard read failed."));
            }
        }) { IsBackground = true, Name = "ptbk-computer-clipboard" };
        worker.SetApartmentState(ApartmentState.STA);
        worker.Start();
        if (await Task.WhenAny(pending, Task.Delay(5000)) != pending)
            throw new InvalidOperationException(write ?
                "Native clipboard write timed out; its outcome is uncertain. Verify clipboard state before retrying." :
                "Native clipboard read timed out; another clipboard operation cannot start until it finishes.");
        object response = await pending;
        RequireAllowed(generation, !write);
        return response;
    }

    /** Read a bounded UI Automation control tree without ever asking for password/value patterns. */
    private static object AccessibilityTree(IntPtr window, int generation)
    {
        Type elementType = Type.GetType("System.Windows.Automation.AutomationElement, UIAutomationClient, Version=4.0.0.0, Culture=neutral, PublicKeyToken=31bf3856ad364e35", false);
        Type walkerType = Type.GetType("System.Windows.Automation.TreeWalker, UIAutomationClient, Version=4.0.0.0, Culture=neutral, PublicKeyToken=31bf3856ad364e35", false);
        if (elementType == null || walkerType == null) return null;
        object element = elementType.GetMethod("FromHandle").Invoke(null, new object[] { window });
        object walker = walkerType.GetField("ControlViewWalker").GetValue(null);
        int remaining = 200;
        return AccessibilityNode(element, elementType, walker, walkerType, 0, generation, Now() + 1800, ref remaining);
    }

    /** Every traversed node checks cancellation; UIA calls stay off the input-monitoring GUI thread. */
    private static object AccessibilityNode(object element, Type elementType, object walker, Type walkerType, int depth, int generation, long deadline, ref int remaining)
    {
        if (element == null || remaining-- <= 0 || depth > 6 || generation != ObservationGeneration || Now() >= deadline) return null;
        object current = elementType.GetProperty("Current").GetValue(element, null);
        Type info = current.GetType();
        bool password = (bool)info.GetProperty("IsPassword").GetValue(current, null);
        object control = info.GetProperty("ControlType").GetValue(current, null);
        string role = (string)control.GetType().GetProperty("ProgrammaticName").GetValue(control, null);
        string name = password ? "" : (string)info.GetProperty("Name").GetValue(current, null);
        List<object> children = new List<object>();
        if (!password && depth < 6 && remaining > 0)
        {
            object child = walkerType.GetMethod("GetFirstChild", new Type[] { elementType }).Invoke(walker, new object[] { element });
            while (child != null && remaining > 0 && generation == ObservationGeneration && Now() < deadline)
            {
                object node = AccessibilityNode(child, elementType, walker, walkerType, depth + 1, generation, deadline, ref remaining);
                if (node != null) children.Add(node);
                child = walkerType.GetMethod("GetNextSibling", new Type[] { elementType }).Invoke(walker, new object[] { child });
            }
        }
        return new { role = role, name = Short(name ?? "", 512), password = password,
            enabled = (bool)info.GetProperty("IsEnabled").GetValue(current, null),
            offscreen = (bool)info.GetProperty("IsOffscreen").GetValue(current, null), children = children };
    }

    /** Move along a real interruptible path; coordinates are primary-screen physical pixels. */
    private static async Task Move(Dictionary<string, object> r, int generation, string dragging)
    {
        Rectangle screen = Screen.PrimaryScreen.Bounds;
        int x = Integer(r, "x", -1, 0, screen.Width - 1), y = Integer(r, "y", -1, 0, screen.Height - 1);
        int duration = Integer(r, "durationMs", 300, 50, 5000);
        Point start; if (!GetCursorPos(out start)) throw new InvalidOperationException("Unable to read the shared system pointer.");
        int targetX = screen.Left + x, targetY = screen.Top + y;
        Stopwatch elapsed = Stopwatch.StartNew();
        do
        {
            RequireAllowed(generation, false);
            double progress = Math.Min(1, elapsed.Elapsed.TotalMilliseconds / duration);
            double eased = progress * progress * (3 - 2 * progress);
            int px = (int)Math.Round(start.X + (targetX - start.X) * eased), py = (int)Math.Round(start.Y + (targetY - start.Y) * eased);
            Rectangle desktop = SystemInformation.VirtualScreen;
            int absoluteX = desktop.Width <= 1 ? 0 : (int)Math.Round((px - desktop.Left) * 65535.0 / (desktop.Width - 1));
            int absoluteY = desktop.Height <= 1 ? 0 : (int)Math.Round((py - desktop.Top) * 65535.0 / (desktop.Height - 1));
            SendMouse(absoluteX, absoluteY, 0, MoveFlag | AbsoluteFlag | VirtualDeskFlag);
            UpdatePointer();
            if (progress >= 1) break;
            await Task.Delay(8);
        } while (true);
    }

    /** Refuse stale commands, secure desktops and invisible/disarmed indicators. */
    private static void RequireAllowed(int generation, bool observation, bool validateContext = true)
    {
        if (!observation && validateContext && ExpectedContext.Length > 0 && ExpectedContext != CurrentContext()) throw new InvalidOperationException("The foreground window changed; acquire a fresh screen before continuing.");
        if (generation != (observation ? ObservationGeneration : Generation)) throw new InvalidOperationException("Desktop operation interrupted; acquire a fresh screen before continuing.");
        if (Closing || Stopped || ManualPaused) throw new InvalidOperationException("Computer Control is paused or stopped.");
        if (Bar == null || !Bar.Visible || Bar.IsDisposed || MouseHook == IntPtr.Zero || KeyboardHook == IntPtr.Zero) throw new InvalidOperationException("Visible desktop indicator and input monitoring are required.");
        if (IndicatorState != "active" && !(observation && IndicatorState == "human-paused")) throw new InvalidOperationException("Computer Control has not been armed by the engine.");
        if (!InteractiveDesktop()) { CancelInputs(); throw new InvalidOperationException("The interactive desktop is locked or unavailable."); }
        if (!observation && (HumanPaused || Now() - LastHuman < 5000)) throw new InvalidOperationException("Human input has priority; wait for five seconds of inactivity.");
        if (Topology != CurrentTopology()) { CancelInputs(); throw new InvalidOperationException("The primary display changed; acquire a fresh screen before continuing."); }
    }

    /** True only on the logged-in visible Default desktop, excluding lock/UAC/screensaver desktops. */
    private static bool InteractiveDesktop()
    {
        if (!Environment.UserInteractive || Process.GetCurrentProcess().SessionId == 0) return false;
        IntPtr desktop = OpenInputDesktop(0, false, 0x0001 | 0x0100);
        if (desktop == IntPtr.Zero) return false;
        try
        {
            StringBuilder name = new StringBuilder(256); uint needed;
            return GetUserObjectInformation(desktop, 2, name, 512, out needed) && name.ToString() == "Default" && SwitchDesktop(desktop);
        }
        finally { CloseDesktop(desktop); }
    }

    /** Report capability and permission separately from engine/local pause state. */
    private static object Status()
    {
        Rectangle screen = Screen.PrimaryScreen.Bounds;
        bool interactive = InteractiveDesktop(), monitored = MouseHook != IntPtr.Zero && KeyboardHook != IntPtr.Zero;
        return new { supported = true, available = interactive && monitored && !Stopped,
            reason = !interactive ? "An unlocked interactive Windows user desktop is required." : !monitored ? "Physical input monitoring is unavailable." : Stopped ? "Computer Control was stopped locally." : "",
            accessibility = interactive, screenRecording = interactive, cursor = "shared",
            primaryScreen = new { width = screen.Width, height = screen.Height, scaleFactor = 1, topology = CurrentTopology() },
            lastHumanInputAt = LastHuman, isPaused = ManualPaused, isStopped = Stopped, context = CurrentContext() };
    }

    /** Local controls are authoritative even if a stale engine sends an active indicator. */
    private static void Pause(bool emit = false) { ManualPaused = true; ObservationGeneration++; CancelInputs(); UpdateCaption(); if (emit) Emit("pause", null); }
    private static void Stop(bool emit = false) { Stopped = true; ManualPaused = true; ObservationGeneration++; CancelInputs(); UpdateCaption(); if (emit) Emit("stop", null); }
    private static void Resume(bool emit = false)
    {
        if (!InteractiveDesktop()) throw new InvalidOperationException("The interactive desktop is unavailable.");
        ManualPaused = false; Stopped = false; HumanPaused = Now() - LastHuman < 5000;
        ObservationGeneration++; CancelInputs(); IndicatorState = "idle"; Bar.Hide(); UpdateCaption(); if (emit) Emit("resume", null);
    }

    /** Cancel a running generation and release only keys/buttons this helper pressed. */
    private static void CancelInputs()
    {
        Generation++;
        foreach (ushort key in new List<ushort>(HeldKeys)) { try { SendKey(key, false); } catch { } }
        foreach (string button in new List<string>(HeldButtons)) { try { MouseButton(button, false); } catch { } }
        HeldKeys.Clear(); HeldButtons.Clear();
    }

    /** Detect real input without recording key names, characters or pointer coordinates. */
    private static void HumanInput()
    {
        long now = Now(); Interlocked.Exchange(ref LastHuman, now); HumanPaused = true; if (Pointer != null) Pointer.Hide(); CancelInputs(); UpdateCaption();
        if (now - LastHumanEvent >= 100) { LastHumanEvent = now; Emit("human-input", null); }
    }
    private static IntPtr MouseEvent(int code, IntPtr message, IntPtr data)
    {
        if (!Closing && code >= 0 && ((MouseHookData)Marshal.PtrToStructure(data, typeof(MouseHookData))).ExtraInfo != OwnInput) HumanInput();
        return CallNextHookEx(MouseHook, code, message, data);
    }
    private static IntPtr KeyboardEvent(int code, IntPtr message, IntPtr data)
    {
        if (!Closing && code >= 0 && ((KeyboardHookData)Marshal.PtrToStructure(data, typeof(KeyboardHookData))).ExtraInfo != OwnInput) HumanInput();
        return CallNextHookEx(KeyboardHook, code, message, data);
    }

    /** Poll desktop transitions and idle resume while the message loop remains responsive. */
    private static void CheckHealth()
    {
        bool interactive = InteractiveDesktop();
        if (!interactive && !DesktopLost)
        {
            DesktopLost = true; IndicatorState = "idle"; ObservationGeneration++; CancelInputs(); UpdateCaption(); Emit("unavailable", "The interactive desktop became unavailable.");
        }
        if (interactive && DesktopLost) { DesktopLost = false; Emit("unavailable", "Desktop restored; reacquire the current screen before continuing."); }
        string topology = CurrentTopology();
        if (Topology != topology)
        {
            Topology = topology; IndicatorState = "idle"; ObservationGeneration++; CancelInputs(); PositionBar(); Emit("unavailable", "Primary display changed; reacquire the current screen.");
        }
        if (Bar.Visible && Screen.PrimaryScreen.WorkingArea != LastWorkArea) PositionBar();
        // Dismiss only an acknowledged, latched stop. Visibility remains mandatory for all live authority.
        if (IndicatorState == "stopped" && Stopped && Bar.Visible && Now() >= StopConfirmationUntil) Bar.Hide();
        if (HumanPaused && Now() - LastHuman >= 5000)
        {
            HumanPaused = false; UpdateCaption();
        }
        UpdatePointer();
    }

    /** Native SendInput packets carry a marker so they cannot trigger the human pause. */
    private static void SendMouse(int x, int y, uint data, uint flags)
    {
        Input packet = new Input { Type = InputMouse, Data = new InputUnion { Mouse = new MouseInput { Dx = x, Dy = y, MouseData = data, Flags = flags, ExtraInfo = OwnInput } } };
        if (SendInput(1, new Input[] { packet }, Marshal.SizeOf(typeof(Input))) != 1) throw new InvalidOperationException("Windows rejected desktop input; check the target's privilege level.");
    }
    private static void MouseButton(string name, bool down)
    {
        uint flags = name == "right" ? (down ? 0x0008u : 0x0010u) : name == "middle" ? (down ? 0x0020u : 0x0040u) : (down ? 0x0002u : 0x0004u);
        SendMouse(0, 0, 0, flags);
        if (down) HeldButtons.Add(name); else HeldButtons.Remove(name);
    }
    private static void SendKey(ushort key, bool down)
    {
        Input packet = new Input { Type = InputKeyboard, Data = new InputUnion { Keyboard = new KeyboardInput { Vk = key, Flags = down ? 0u : KeyUpFlag, ExtraInfo = OwnInput } } };
        if (SendInput(1, new Input[] { packet }, Marshal.SizeOf(typeof(Input))) != 1) throw new InvalidOperationException("Windows rejected keyboard input; check the target's privilege level.");
        if (down) HeldKeys.Add(key); else HeldKeys.Remove(key);
    }
    private static void SendUnicode(char character, bool up)
    {
        Input packet = new Input { Type = InputKeyboard, Data = new InputUnion { Keyboard = new KeyboardInput { Scan = character, Flags = UnicodeFlag | (up ? KeyUpFlag : 0u), ExtraInfo = OwnInput } } };
        if (SendInput(1, new Input[] { packet }, Marshal.SizeOf(typeof(Input))) != 1) throw new InvalidOperationException("Windows rejected text input; check the target's privilege level.");
    }

    /** Translate common MCP key names, failing explicitly for unsupported combinations. */
    private static ushort KeyCode(string name)
    {
        if (name == null) throw new ArgumentException("Invalid key name.");
        string key = name.ToUpperInvariant().Replace("_L", "").Replace("_R", "").Replace("_", "").Replace("-", "");
        switch (key)
        {
            case "CTRL": case "CONTROL": return 0x11;
            case "ALT": case "OPTION": return 0x12;
            case "SHIFT": return 0x10;
            case "META": case "SUPER": case "WIN": case "WINDOWS": case "COMMAND": case "CMD": return 0x5b;
            case "ENTER": case "RETURN": return 0x0d;
            case "TAB": return 0x09;
            case "ESC": case "ESCAPE": return 0x1b;
            case "SPACE": return 0x20;
            case "BACKSPACE": return 0x08;
            case "DELETE": case "DEL": return 0x2e;
            case "INSERT": return 0x2d;
            case "HOME": return 0x24;
            case "END": return 0x23;
            case "PAGEUP": return 0x21;
            case "PAGEDOWN": return 0x22;
            case "LEFT": case "ARROWLEFT": return 0x25;
            case "UP": case "ARROWUP": return 0x26;
            case "RIGHT": case "ARROWRIGHT": return 0x27;
            case "DOWN": case "ARROWDOWN": return 0x28;
            case "CAPSLOCK": return 0x14;
        }
        int function;
        if (key.StartsWith("F") && Int32.TryParse(key.Substring(1), out function) && function >= 1 && function <= 24) return (ushort)(0x70 + function - 1);
        if (name.Length == 1)
        {
            short mapped = VkKeyScan(name[0]);
            if (mapped != -1 && (mapped & 0xff00) == 0) return (ushort)(mapped & 0xff);
            if (key[0] >= 'A' && key[0] <= 'Z') return key[0];
            if (key[0] >= '0' && key[0] <= '9') return key[0];
        }
        throw new ArgumentException("Unsupported key name; use text input for arbitrary characters.");
    }

    /** Attribute the last displayed lease, including when a human has paused or stopped it. */
    private static void UpdateCaption()
    {
        if (Caption == null) return;
        bool stopped = Stopped || IndicatorState == "stopped";
        bool paused = ManualPaused || IndicatorState == "paused";
        bool human = HumanPaused || IndicatorState == "human-paused";
        bool active = IndicatorState == "active" && !stopped && !paused && !human && !DesktopLost;
        string state = stopped ? "Stopped" : DesktopLost ? "Desktop unavailable" : paused ? "Paused" : human ? "You have control"
            : active ? "Controlling this computer" : "Not controlling this computer";
        string title = Agent.Length > 0 ? "Promptbook \u00B7 " + Agent : "Promptbook";
        Caption.Text = title;
        Detail.Text = state;
        Bar.SetStatusColor(stopped ? StopTint : paused ? PausedTint : active ? ActiveTint : SecondaryText);
        PauseButton.Text = paused && !stopped ? "Resume" : "Pause";
        PauseButton.Enabled = !stopped;
        StopButton.Enabled = !stopped;
        string tooltip = title + "\n" + state + (Project.Length == 0 ? "" : "\nProject: " + Project);
        if (TooltipText != tooltip)
        {
            TooltipText = tooltip;
            CapsuleTooltip.SetToolTip(Bar, tooltip);
            CapsuleTooltip.SetToolTip(Caption, tooltip);
            CapsuleTooltip.SetToolTip(Detail, tooltip);
        }
        UpdatePointer();
    }

    /** The shared pointer marker cannot be shown while the agent does not own active input. */
    private static void UpdatePointer()
    {
        if (Pointer == null || Pointer.IsDisposed) return;
        Point point;
        if (Closing || Stopped || ManualPaused || HumanPaused || DesktopLost || IndicatorState != "active" || Bar == null || !Bar.Visible || !GetCursorPos(out point))
        {
            Pointer.CancelPulse();
            Pointer.Hide();
            return;
        }
        Pointer.Location = new System.Drawing.Point(point.X - Pointer.Width / 2, point.Y - Pointer.Height / 2);
        if (!Pointer.Visible) Pointer.Show();
    }

    /** Anchor the capsule in the primary work area, above a bottom taskbar, at the display's pixel scale. */
    private static void PositionBar()
    {
        Rectangle work = Screen.PrimaryScreen.WorkingArea;
        if (!Screen.PrimaryScreen.Bounds.IntersectsWith(Bar.Bounds)) Bar.Location = work.Location;
        uint dpi = 96;
        try { uint nativeDpi = GetDpiForWindow(Bar.Handle); if (nativeDpi != 0) dpi = nativeDpi; }
        catch (EntryPointNotFoundException) { }
        Func<int, int> px = dip => (int)Math.Round(dip * dpi / 96.0);
        if (CapsuleDpi != dpi)
        {
            CapsuleDpi = dpi;
            Bar.ClientSize = new Size(px(376), px(54));
            Caption.SetBounds(px(26), px(8), px(191), px(18));
            Detail.SetBounds(px(26), px(26), px(191), px(18));
            PauseButton.SetBounds(px(224), px(12), px(72), px(30));
            StopButton.SetBounds(px(304), px(12), px(60), px(30));
            Pointer.ClientSize = new Size(px(46), px(46));
        }
        int margin = px(12);
        Bar.Location = new System.Drawing.Point(Math.Max(work.Left, work.Right - Bar.Width - margin),
            Math.Max(work.Top, work.Bottom - Bar.Height - margin));
        LastWorkArea = work;
    }
    private static string CurrentContext() { return GetForegroundWindow().ToInt64().ToString("x", System.Globalization.CultureInfo.InvariantCulture); }
    private static string CurrentTopology()
    {
        Screen screen = Screen.PrimaryScreen; Rectangle b = screen.Bounds;
        return screen.DeviceName + ":" + b.Left + "," + b.Top + ":" + b.Width + "x" + b.Height;
    }
    private static long Now() { return DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(); }
    private static string Short(string value, int limit) { return value.Length <= limit ? value : value.Substring(0, limit); }
    private static object Value(Dictionary<string, object> r, string key) { object value; return r.TryGetValue(key, out value) ? value : null; }
    private static string Text(Dictionary<string, object> r, string key, string fallback) { object value = Value(r, key); return value is string ? (string)value : fallback; }
    private static bool Bool(Dictionary<string, object> r, string key) { object value = Value(r, key); return value is bool && (bool)value; }
    private static int Integer(Dictionary<string, object> r, string key, int fallback, int min, int max)
    {
        object raw = Value(r, key); double value = raw == null ? fallback : Convert.ToDouble(raw, System.Globalization.CultureInfo.InvariantCulture);
        if (Double.IsNaN(value) || Double.IsInfinity(value) || value < min || value > max) throw new ArgumentException("Desktop coordinates or operation values are out of range.");
        return (int)Math.Round(value);
    }
    private static string ButtonName(Dictionary<string, object> r)
    {
        string button = Text(r, "button", "left").ToLowerInvariant();
        if (button != "left" && button != "middle" && button != "right") throw new ArgumentException("Unsupported mouse button.");
        return button;
    }
    private static void Emit(string name, string reason) { Write(new { @event = name, reason = reason, lastHumanInputAt = LastHuman }); }
    private static void Write(object value)
    {
        if (!Output.IsAddingCompleted) Output.Add(new ProtocolItem(value, null));
    }
    private static void WriteFlushed(object value)
    {
        using (ManualResetEventSlim flushed = new ManualResetEventSlim(false))
        {
            Output.Add(new ProtocolItem(value, flushed));
            flushed.Wait(2000);
        }
    }
    private static void WriteResponses()
    {
        try
        {
            foreach (ProtocolItem item in Output.GetConsumingEnumerable())
            {
                try { Console.Out.WriteLine(Json.Serialize(item.Value)); Console.Out.Flush(); }
                finally { if (item.Flushed != null) { try { item.Flushed.Set(); } catch (ObjectDisposedException) { } } }
            }
        }
        catch
        {
            if (!Closing && Bar != null && !Bar.IsDisposed)
            {
                try { Bar.BeginInvoke((Action)delegate { Closing = true; ObservationGeneration++; CancelInputs(); Bar.Close(); }); } catch { }
            }
        }
    }
}
'@

try {
    Add-Type -TypeDefinition $source -ReferencedAssemblies @('System.Windows.Forms', 'System.Drawing', 'System.Web.Extensions') -ErrorAction Stop | Out-Null
    [PromptbookDesktop]::Run()
}
catch {
    # Deliberately exclude exception text, which can contain arbitrary request content.
    [Console]::Out.WriteLine('{"event":"unavailable","reason":"The native Windows desktop helper could not start."}')
    [Console]::Out.Flush()
    exit 1
}
