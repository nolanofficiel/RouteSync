/*
 * RouteSync — application Windows (bureau).
 * ---------------------------------------------------------------------------
 * - Fenetre native avec l'interface GPS integree (WebView2, page du serveur local).
 * - Barre de controle : etat et arret/demarrage du serveur compagnon et de la telemetrie,
 *   installation / reparation de la telemetrie (plugin du jeu + serveur de telemetrie).
 * - Icone pres de l'horloge : la fenetre fermee, l'application reste en arriere-plan
 *   (le serveur et la telemetrie restent actifs). "Quitter completement" arrete tout.
 * - Demarrage avec Windows (raccourci --tray).
 * Compile par tools/build-release.ps1 avec csc.exe (.NET Framework 4.x, C# 5).
 */

using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Net;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

namespace RouteSyncApp
{
    internal sealed class Options
    {
        public string AppDir;
        public int Port = 2000;
        public bool Tray;
    }

    internal sealed class DoubleBufferedPanel : Panel
    {
        public DoubleBufferedPanel()
        {
            DoubleBuffered = true;
            ResizeRedraw = true;
        }
    }

    internal static class Program
    {
        [DllImport("user32.dll", CharSet = CharSet.Auto)]
        private static extern bool PostMessage(IntPtr hWnd, uint msg, IntPtr wParam, IntPtr lParam);

        [DllImport("user32.dll", CharSet = CharSet.Auto)]
        private static extern uint RegisterWindowMessage(string lpString);

        public static readonly uint ShowWindowMessage = RegisterWindowMessage("RouteSyncDesktopShowWindow");

        [STAThread]
        private static void Main(string[] args)
        {
            bool created;
            using (Mutex mutex = new Mutex(true, "Local\\RouteSyncDesktopApp", out created))
            {
                if (!created)
                {
                    // Deja lancee : demander a l'instance existante d'afficher sa fenetre.
                    PostMessage(new IntPtr(0xFFFF), ShowWindowMessage, IntPtr.Zero, IntPtr.Zero);
                    return;
                }

                Options opts = new Options();
                opts.AppDir = Path.GetDirectoryName(Application.ExecutablePath);
                for (int i = 0; i < args.Length; i++)
                {
                    string a = args[i];
                    int p;
                    if (a == "--tray") opts.Tray = true;
                    else if (a == "--app-dir" && i + 1 < args.Length) opts.AppDir = args[++i];
                    else if (a.StartsWith("--app-dir=")) opts.AppDir = a.Substring("--app-dir=".Length);
                    else if (a == "--port" && i + 1 < args.Length && int.TryParse(args[++i], out p)) opts.Port = p;
                    else if (a.StartsWith("--port=") && int.TryParse(a.Substring("--port=".Length), out p)) opts.Port = p;
                }

                Application.EnableVisualStyles();
                Application.SetCompatibleTextRenderingDefault(false);
                Application.Run(new MainForm(opts));
            }
        }
    }

    internal sealed class MainForm : Form
    {
        // Couleurs (mêmes tons que l'interface GPS).
        private static readonly Color Bg = Color.FromArgb(11, 14, 17);
        private static readonly Color PanelBg = Color.FromArgb(16, 21, 26);
        private static readonly Color Border = Color.FromArgb(28, 36, 44);
        private static readonly Color TextCol = Color.FromArgb(232, 238, 243);
        private static readonly Color Muted = Color.FromArgb(139, 152, 165);
        private static readonly Color Accent = Color.FromArgb(255, 177, 0);
        private static readonly Color Green = Color.FromArgb(61, 220, 132);
        private static readonly Color Orange = Color.FromArgb(255, 176, 32);
        private static readonly Color Red = Color.FromArgb(255, 93, 93);
        private static readonly Color BtnBg = Color.FromArgb(24, 32, 40);
        private static readonly Color BtnHover = Color.FromArgb(38, 49, 59);

        private static readonly Font NormFont = new Font("Segoe UI", 9.5f);
        private static readonly Font BoldFont = new Font("Segoe UI", 9.5f, FontStyle.Bold);
        private static readonly Font BrandFont = new Font("Segoe UI", 14f, FontStyle.Bold);
        private static readonly Font SmallFont = new Font("Segoe UI", 8.5f);
        private static readonly Font StatusFont = new Font("Segoe UI", 9.5f, FontStyle.Bold);

        private const int HeaderH = 96;
        private const string DiscordUrl = "https://discord.gg/FJbK9V9wRR";
        private const string HintDefault = "Fermer la fenetre garde RouteSync, le serveur et la telemetrie actifs en arriere-plan.";
        private static readonly string HintDefaultText = "Fermer la fenêtre garde RouteSync, le serveur et la télémétrie actifs en arrière-plan (icône près de l'horloge).";

        private readonly Options opts;
        private readonly string baseUrl;
        private readonly JavaScriptSerializer json = new JavaScriptSerializer();

        private DoubleBufferedPanel header;
        private PictureBox picLogo;
        private Label lblBrand, lblVersion, lblHint, lblServer, lblTelemetry, lblGame, lblWebError;
        private Button btnCarte, btnParams, btnServer, btnTelemetry, btnInstall, btnUpdate, btnDiscord;
        private WebView2 web;
        private NotifyIcon tray;
        private ContextMenuStrip trayMenu;
        private ToolStripMenuItem miShow, miDiscord, miServer, miTelemetry, miInstall, miUpdate, miAutostart, miQuit;
        private System.Windows.Forms.Timer pollTimer;

        // Etat
        private bool allowVisible;
        private bool initialized;
        private bool webReady;
        private bool webFailed;
        private string view = "map";
        private bool serverUp;
        private string serverVersion = "";
        private bool telemReachable, telemExeFound, telemStoppedByUser;
        private string gameStatus = "";
        private bool wantServerRunning = true;
        private bool startingServer, stoppingServer, busyTelemetry, busyInstall, quitting, pollBusy;
        private bool trayBalloonShown;
        private string startError;
        private DateTime lastStartAttempt = DateTime.MinValue;
        private string appVersion = "";
        private bool updateAvailable, updateApplying, updateBusy;
        private string updateLatest = "", updateStatus = "";

        public MainForm(Options o)
        {
            opts = o;
            baseUrl = "http://127.0.0.1:" + opts.Port;
            allowVisible = !opts.Tray;
            appVersion = ReadLocalVersion();

            Text = "RouteSync" + (appVersion.Length > 0 ? " v" + appVersion : "");
            try { Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath); } catch (Exception) { }
            BackColor = Bg;
            ClientSize = new Size(1280, 800);
            MinimumSize = new Size(1000, 640);
            StartPosition = FormStartPosition.CenterScreen;
            KeyPreview = false;

            BuildHeader();
            BuildWeb();
            BuildTray();
            pollTimer = new System.Windows.Forms.Timer();
            pollTimer.Interval = 1200;
            pollTimer.Tick += delegate { PollTick(); };

            Resize += delegate { LayoutAll(); };
            UpdateUi();
        }

        /* ===================== Interface ===================== */

        private Label NewLabel(string text, Font font, Color color)
        {
            Label l = new Label();
            l.Text = text;
            l.Font = font;
            l.ForeColor = color;
            l.BackColor = PanelBg;
            l.AutoSize = false;
            l.AutoEllipsis = true;
            l.UseMnemonic = false;
            return l;
        }

        private Button NewFlatButton(string text, Color back, Color hover)
        {
            Button b = new Button();
            b.Text = text;
            b.Font = NormFont;
            b.ForeColor = TextCol;
            b.BackColor = back;
            b.FlatStyle = FlatStyle.Flat;
            b.FlatAppearance.BorderSize = 1;
            b.FlatAppearance.BorderColor = Border;
            b.FlatAppearance.MouseOverBackColor = hover;
            b.FlatAppearance.MouseDownBackColor = hover;
            b.UseVisualStyleBackColor = false;
            b.TabStop = false;
            b.Cursor = Cursors.Hand;
            b.UseMnemonic = false;
            return b;
        }

        private void BuildHeader()
        {
            header = new DoubleBufferedPanel();
            header.BackColor = PanelBg;
            header.Paint += HeaderPaint;

            picLogo = new PictureBox();
            picLogo.SizeMode = PictureBoxSizeMode.Zoom;
            picLogo.BackColor = PanelBg;
            picLogo.TabStop = false;
            try { using (Icon ic = Icon.ExtractAssociatedIcon(Application.ExecutablePath)) { picLogo.Image = ic.ToBitmap(); } } catch (Exception) { }

            lblBrand = NewLabel("RouteSync", BrandFont, TextCol);
            lblBrand.AutoEllipsis = false;
            lblVersion = NewLabel("", NormFont, Muted);
            lblVersion.AutoEllipsis = false;

            btnCarte = NewFlatButton("Carte", PanelBg, BtnHover);
            btnCarte.FlatAppearance.BorderSize = 0;
            btnCarte.Click += delegate { SetView("map"); };

            btnParams = NewFlatButton("Paramètres", PanelBg, BtnHover);
            btnParams.FlatAppearance.BorderSize = 0;
            btnParams.Click += delegate { SetView("settings"); };

            lblHint = NewLabel(HintDefaultText, SmallFont, Muted);

            lblServer = NewLabel("● Serveur : …", StatusFont, Muted);
            lblTelemetry = NewLabel("● Télémétrie : …", StatusFont, Muted);
            lblGame = NewLabel("● Jeu : …", StatusFont, Muted);

            btnInstall = NewFlatButton("Installer / réparer la télémétrie", BtnBg, BtnHover);
            btnInstall.Click += delegate { InstallTelemetry(); };

            btnUpdate = NewFlatButton("Mettre à jour", Accent, Color.FromArgb(255, 194, 56));
            btnUpdate.ForeColor = Color.FromArgb(27, 19, 0);
            btnUpdate.Font = BoldFont;
            btnUpdate.FlatAppearance.BorderColor = Accent;
            btnUpdate.FlatAppearance.MouseDownBackColor = Color.FromArgb(230, 158, 0);
            btnUpdate.Visible = false;
            btnUpdate.Click += delegate { ApplyUpdate(); };

            btnDiscord = NewFlatButton("Discord", BtnBg, BtnHover);
            btnDiscord.Click += delegate { OpenExternal(DiscordUrl); };
            ToolTip tips = new ToolTip();
            tips.SetToolTip(btnDiscord, "Support et communauté : serveur Discord RouteSync");

            btnTelemetry = NewFlatButton("Arrêter la télémétrie", BtnBg, BtnHover);
            btnTelemetry.Click += delegate { ToggleTelemetry(); };

            btnServer = NewFlatButton("Arrêter le serveur", BtnBg, BtnHover);
            btnServer.Click += delegate { if (serverUp) StopServer(); else StartServer(); };

            header.Controls.Add(picLogo);
            header.Controls.Add(lblBrand);
            header.Controls.Add(lblVersion);
            header.Controls.Add(btnCarte);
            header.Controls.Add(btnParams);
            header.Controls.Add(lblHint);
            header.Controls.Add(lblServer);
            header.Controls.Add(lblTelemetry);
            header.Controls.Add(lblGame);
            header.Controls.Add(btnDiscord);
            header.Controls.Add(btnUpdate);
            header.Controls.Add(btnInstall);
            header.Controls.Add(btnTelemetry);
            header.Controls.Add(btnServer);
            Controls.Add(header);
        }

        private void BuildWeb()
        {
            try
            {
                web = new WebView2();
                web.DefaultBackgroundColor = Bg;
                web.AllowExternalDrop = false;
                Controls.Add(web);
            }
            catch (Exception ex)
            {
                webFailed = true;
                ShowWebError("Affichage intégré indisponible : " + ex.Message);
            }
            lblWebError = new Label();
            lblWebError.BackColor = Bg;
            lblWebError.ForeColor = Muted;
            lblWebError.Font = NormFont;
            lblWebError.TextAlign = ContentAlignment.MiddleCenter;
            lblWebError.Visible = false;
            Controls.Add(lblWebError);
            lblWebError.BringToFront();
        }

        private void ShowWebError(string message)
        {
            webFailed = true;
            if (web != null) web.Visible = false;
            lblWebError.Text = message;
            lblWebError.Visible = true;
            lblWebError.BringToFront();
        }

        private void BuildTray()
        {
            trayMenu = new ContextMenuStrip();
            miShow = new ToolStripMenuItem("Ouvrir RouteSync");
            miShow.Font = BoldFont;
            miShow.Click += delegate { ShowMainWindow(); };
            miDiscord = new ToolStripMenuItem("Support : serveur Discord");
            miDiscord.Click += delegate { OpenExternal(DiscordUrl); };
            miServer = new ToolStripMenuItem("Arrêter le serveur");
            miServer.Click += delegate { if (serverUp) StopServer(); else StartServer(); };
            miTelemetry = new ToolStripMenuItem("Arrêter la télémétrie");
            miTelemetry.Click += delegate { ToggleTelemetry(); };
            miInstall = new ToolStripMenuItem("Installer / réparer la télémétrie…");
            miInstall.Click += delegate { InstallTelemetry(); };
            miUpdate = new ToolStripMenuItem("Mettre à jour");
            miUpdate.Visible = false;
            miUpdate.Click += delegate { ApplyUpdate(); };
            miAutostart = new ToolStripMenuItem("Lancer au démarrage avec Windows");
            miAutostart.Click += delegate { ToggleAutostart(); };
            miQuit = new ToolStripMenuItem("Quitter complètement (arrête serveur et télémétrie)");
            miQuit.Click += delegate { QuitAll(); };

            trayMenu.Items.Add(miShow);
            trayMenu.Items.Add(miDiscord);
            trayMenu.Items.Add(new ToolStripSeparator());
            trayMenu.Items.Add(miServer);
            trayMenu.Items.Add(miTelemetry);
            trayMenu.Items.Add(miInstall);
            trayMenu.Items.Add(miUpdate);
            trayMenu.Items.Add(new ToolStripSeparator());
            trayMenu.Items.Add(miAutostart);
            trayMenu.Items.Add(new ToolStripSeparator());
            trayMenu.Items.Add(miQuit);

            tray = new NotifyIcon();
            try { tray.Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath); } catch (Exception) { tray.Icon = SystemIcons.Application; }
            tray.Text = "RouteSync";
            tray.ContextMenuStrip = trayMenu;
            tray.Visible = true;
            tray.DoubleClick += delegate { ShowMainWindow(); };
            tray.BalloonTipClicked += delegate { ShowMainWindow(); };
        }

        private void HeaderPaint(object sender, PaintEventArgs e)
        {
            Graphics g = e.Graphics;
            using (SolidBrush b = new SolidBrush(PanelBg)) g.FillRectangle(b, header.ClientRectangle);
            using (Pen p = new Pen(Border)) g.DrawLine(p, 0, 51, header.Width, 51);
            using (Pen p = new Pen(Border)) g.DrawLine(p, 0, header.Height - 1, header.Width, header.Height - 1);
            Button active = view == "settings" ? btnParams : btnCarte;
            if (active != null)
            {
                using (Pen p = new Pen(Accent, 3)) g.DrawLine(p, active.Left + 4, 51, active.Right - 4, 51);
            }
        }

        private void LayoutAll()
        {
            if (header == null) return;
            int w = ClientSize.Width;
            int h = ClientSize.Height;
            header.SetBounds(0, 0, w, HeaderH);

            // Ligne 1 : logo + marque + version + navigation (gauche), etats (droite).
            picLogo.SetBounds(12, 11, 32, 32);
            // Largeur du libelle "RouteSync" : 107 px mesures en Segoe UI 14 pt gras
            // (TextRenderer) ; un cadre de 102 px coupait le "c" final.
            lblBrand.SetBounds(52, 12, 120, 28);
            lblVersion.SetBounds(176, 16, 74, 22);
            btnCarte.SetBounds(260, 8, 82, 36);
            btnParams.SetBounds(344, 8, 104, 36);

            int right = w - 16;
            int gw = TextRenderer.MeasureText(lblGame.Text, StatusFont).Width + 4;
            lblGame.SetBounds(right - gw, 16, gw, 22);
            right -= gw + 20;
            int tw = TextRenderer.MeasureText(lblTelemetry.Text, StatusFont).Width + 4;
            lblTelemetry.SetBounds(right - tw, 16, tw, 22);
            right -= tw + 20;
            int sw = TextRenderer.MeasureText(lblServer.Text, StatusFont).Width + 4;
            lblServer.SetBounds(right - sw, 16, sw, 22);

            // Ligne 2 : aide (gauche), boutons d'action (droite).
            int bx = w - 16;
            int by = 58;
            int bh = 30;
            bx = PlaceButton(btnServer, bx, by, bh);
            bx -= 8;
            bx = PlaceButton(btnTelemetry, bx, by, bh);
            bx -= 8;
            bx = PlaceButton(btnInstall, bx, by, bh);
            if (btnUpdate.Visible)
            {
                bx -= 8;
                bx = PlaceButton(btnUpdate, bx, by + 1, bh - 2);
            }
            bx -= 8;
            bx = PlaceButton(btnDiscord, bx, by, bh);

            lblHint.SetBounds(16, 63, Math.Max(60, bx - 16 - 20), 20);

            // Zone de l'interface GPS.
            int top = HeaderH;
            int wh = Math.Max(40, h - top);
            if (web != null) web.SetBounds(0, top, w, wh);
            if (lblWebError != null) lblWebError.SetBounds(0, top, w, wh);
        }

        private int PlaceButton(Button b, int right, int y, int height)
        {
            int width = TextRenderer.MeasureText(b.Text, b.Font).Width + 26;
            if (width < 110) width = 110;
            b.SetBounds(right - width, y, width, height);
            return right - width;
        }

        private void SetView(string v)
        {
            view = v;
            UpdateUi();
            if (webReady) ShowCurrentView();
        }

        private string PlaceholderHtml()
        {
            bool starting = startingServer || (wantServerRunning && !serverUp);
            string title = starting ? "Démarrage du serveur…" : "Serveur arrêté";
            string sub = starting
                ? "Le GPS s'affichera dès que le serveur répond."
                : "Cliquez sur « Démarrer le serveur » en haut de la fenêtre pour afficher le GPS.";
            return "<!doctype html><html><head><meta charset=\"utf-8\"><style>"
                + "html,body{height:100%;margin:0;background:#0b0e11;color:#8b98a5;font-family:'Segoe UI',Arial,sans-serif;display:flex;align-items:center;justify-content:center}"
                + "div{text-align:center;padding:24px}h1{font-size:20px;color:#e8eef3;font-weight:600;margin:0 0 8px}p{margin:0;font-size:13px}"
                + "</style></head><body><div><h1>" + title + "</h1><p>" + sub + "</p></div></body></html>";
        }

        private void ShowCurrentView()
        {
            if (!webReady || web == null || web.CoreWebView2 == null) return;
            try
            {
                if (!serverUp)
                {
                    web.CoreWebView2.NavigateToString(PlaceholderHtml());
                }
                else
                {
                    web.CoreWebView2.Navigate(baseUrl + (view == "settings" ? "/settings.html" : "/"));
                }
            }
            catch (Exception) { }
        }

        private async void InitWebView()
        {
            if (web == null) return;
            try
            {
                string udf = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "RouteSync", "WebView2");
                Directory.CreateDirectory(udf);
                CoreWebView2Environment env = await CoreWebView2Environment.CreateAsync(null, udf, null);
                await web.EnsureCoreWebView2Async(env);
                CoreWebView2 core = web.CoreWebView2;
                core.Settings.AreDevToolsEnabled = false;
                core.Settings.IsStatusBarEnabled = false;
                core.NewWindowRequested += OnNewWindow;
                core.SourceChanged += OnSourceChanged;
                webFailed = false;
                webReady = true;
                if (lblWebError != null) lblWebError.Visible = false;
                if (web != null) web.Visible = true;
                ShowCurrentView();
            }
            catch (Exception ex)
            {
                ShowWebError("Affichage intégré indisponible : " + ex.Message
                    + "\r\nInstallez « Microsoft Edge WebView2 Runtime » puis relancez RouteSync.");
            }
        }

        private void OnNewWindow(object sender, CoreWebView2NewWindowRequestedEventArgs e)
        {
            e.Handled = true;
            OpenExternal(e.Uri);
        }

        private void OnSourceChanged(object sender, object e)
        {
            try
            {
                string src = web.CoreWebView2.Source;
                if (src != null && src.StartsWith(baseUrl, StringComparison.OrdinalIgnoreCase))
                {
                    string next = src.IndexOf("/settings", StringComparison.OrdinalIgnoreCase) >= 0 ? "settings" : "map";
                    if (next != view) { view = next; UpdateUi(); }
                }
            }
            catch (Exception) { }
        }

        private static void OpenExternal(string url)
        {
            try
            {
                if (url != null && (url.StartsWith("http://", StringComparison.OrdinalIgnoreCase) || url.StartsWith("https://", StringComparison.OrdinalIgnoreCase)))
                    Process.Start(url);
            }
            catch (Exception) { }
        }

        /* ===================== Cycle de vie ===================== */

        private bool allowSetVisible;
        protected override void SetVisibleCore(bool value)
        {
            if (!allowVisible && !allowSetVisible)
            {
                value = false;
                if (!IsHandleCreated) CreateHandle();
            }
            base.SetVisibleCore(value);
        }

        protected override void OnHandleCreated(EventArgs e)
        {
            base.OnHandleCreated(e);
            if (initialized) return;
            initialized = true;
            LayoutAll();
            WriteVisibilityMarker();
            InitWebView();
            MigrateLegacyAutostart();
            pollTimer.Start();
            PollTick();
        }

        protected override void WndProc(ref Message m)
        {
            if (m.Msg == (int)Program.ShowWindowMessage)
            {
                ShowMainWindow();
                return;
            }
            base.WndProc(ref m);
        }

        private void ShowMainWindow()
        {
            allowSetVisible = true;
            if (!Visible) Show();
            if (WindowState == FormWindowState.Minimized) WindowState = FormWindowState.Normal;
            ShowInTaskbar = true;
            Activate();
            BringToFront();
            WriteVisibilityMarker();
            if (webFailed && !webReady) InitWebView();
        }

        // Fichier lu par tools/update-apply.js : fenetre ouverte ou en arriere-plan
        // avant la mise a jour, pour relancer l'application dans le meme etat.
        private static string MarkerFile
        {
            get { return Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "RouteSync", "visible"); }
        }

        private void WriteVisibilityMarker()
        {
            try
            {
                Directory.CreateDirectory(Path.GetDirectoryName(MarkerFile));
                File.WriteAllText(MarkerFile, Visible ? "1" : "0");
            }
            catch (Exception) { }
        }

        protected override void OnVisibleChanged(EventArgs e)
        {
            base.OnVisibleChanged(e);
            if (initialized) WriteVisibilityMarker();
        }

        protected override void OnFormClosing(FormClosingEventArgs e)
        {
            if (!quitting && e.CloseReason == CloseReason.UserClosing)
            {
                e.Cancel = true;
                Hide();
                WriteVisibilityMarker();
                if (!trayBalloonShown && tray != null)
                {
                    trayBalloonShown = true;
                    tray.ShowBalloonTip(4000, "RouteSync continue en arrière-plan",
                        "Le serveur et la télémétrie restent actifs. Clic droit sur l'icône près de l'horloge pour quitter complètement.",
                        ToolTipIcon.Info);
                }
                return;
            }
            base.OnFormClosing(e);
        }

        protected override void OnFormClosed(FormClosedEventArgs e)
        {
            try { if (pollTimer != null) pollTimer.Stop(); } catch (Exception) { }
            try { if (tray != null) { tray.Visible = false; tray.Dispose(); } } catch (Exception) { }
            base.OnFormClosed(e);
        }

        /* ===================== Version de l'application ===================== */

        private string ReadLocalVersion()
        {
            try
            {
                string file = Path.Combine(opts.AppDir, "package.json");
                if (File.Exists(file))
                {
                    Dictionary<string, object> pkg = AsDict(json.DeserializeObject(File.ReadAllText(file, Encoding.UTF8)));
                    string v = DictStr(pkg, "version");
                    if (v.Length > 0) return v;
                }
            }
            catch (Exception) { }
            return "";
        }

        /* ===================== Requetes HTTP locales ===================== */

        private static string TryRequest(string method, string url, string jsonBody, int timeoutMs)
        {
            try
            {
                HttpWebRequest req = (HttpWebRequest)WebRequest.Create(url);
                req.Method = method;
                req.Proxy = null;
                req.KeepAlive = false;
                req.Timeout = timeoutMs;
                req.ReadWriteTimeout = timeoutMs;
                req.Accept = "application/json";
                if (jsonBody != null)
                {
                    req.ContentType = "application/json";
                    byte[] data = Encoding.UTF8.GetBytes(jsonBody);
                    req.ContentLength = data.Length;
                    using (Stream s = req.GetRequestStream()) s.Write(data, 0, data.Length);
                }
                using (HttpWebResponse resp = (HttpWebResponse)req.GetResponse())
                using (StreamReader sr = new StreamReader(resp.GetResponseStream(), Encoding.UTF8))
                    return sr.ReadToEnd();
            }
            catch (WebException ex)
            {
                // Reponse d'erreur JSON (400, 409, 500...) : on renvoie le corps pour afficher le vrai message.
                try
                {
                    if (ex.Response != null)
                    {
                        using (HttpWebResponse resp = (HttpWebResponse)ex.Response)
                        using (StreamReader sr = new StreamReader(resp.GetResponseStream(), Encoding.UTF8))
                            return sr.ReadToEnd();
                    }
                }
                catch (Exception) { }
                return null;
            }
            catch (Exception)
            {
                return null;
            }
        }

        private static bool IsPingOk(string body)
        {
            return body != null && body.IndexOf("\"ok\":true", StringComparison.Ordinal) >= 0;
        }

        private static Dictionary<string, object> AsDict(object o) { return o as Dictionary<string, object>; }

        private static bool DictBool(Dictionary<string, object> d, string key)
        {
            if (d == null) return false;
            object v;
            if (!d.TryGetValue(key, out v) || v == null) return false;
            if (v is bool) return (bool)v;
            bool b;
            return bool.TryParse(Convert.ToString(v), out b) && b;
        }

        private static string DictStr(Dictionary<string, object> d, string key)
        {
            if (d == null) return "";
            object v;
            if (!d.TryGetValue(key, out v) || v == null) return "";
            return Convert.ToString(v);
        }

        /* ===================== Etat (toutes les 1,2 s) ===================== */

        private void PollTick()
        {
            if (pollBusy) return;
            pollBusy = true;
            Task.Run(delegate
            {
                Dictionary<string, object> r = new Dictionary<string, object>();
                string ping = TryRequest("GET", baseUrl + "/api/ping", null, 1000);
                if (!IsPingOk(ping)) { r["up"] = false; return r; }
                r["up"] = true;
                try
                {
                    Dictionary<string, object> p = AsDict(json.DeserializeObject(ping));
                    if (p != null) r["version"] = DictStr(p, "serverVersion");
                }
                catch (Exception) { }
                string diag = TryRequest("GET", baseUrl + "/api/diag", null, 2500);
                if (diag != null)
                {
                    try
                    {
                        Dictionary<string, object> d = AsDict(json.DeserializeObject(diag));
                        if (d != null)
                        {
                            r["diag"] = true;
                            r["status"] = DictStr(d, "status");
                            Dictionary<string, object> t = AsDict(d.ContainsKey("telemetry") ? d["telemetry"] : null);
                            if (t != null)
                            {
                                r["telemReachable"] = DictBool(t, "reachable");
                                r["telemExe"] = DictBool(t, "serverExeFound");
                                r["telemStopped"] = DictBool(t, "stoppedByUser");
                            }
                            Dictionary<string, object> u = AsDict(d.ContainsKey("update") ? d["update"] : null);
                            if (u != null)
                            {
                                r["updAvailable"] = DictBool(u, "updateAvailable");
                                r["updLatest"] = DictStr(u, "latest");
                                r["updApplying"] = DictBool(u, "applying");
                                r["updStatus"] = DictStr(u, "status");
                            }
                        }
                    }
                    catch (Exception) { }
                }
                return r;
            }).ContinueWith(delegate(Task<Dictionary<string, object>> t)
            {
                Dictionary<string, object> res = t.Status == TaskStatus.RanToCompletion ? t.Result : null;
                try
                {
                    BeginInvoke((Action)(delegate
                    {
                        pollBusy = false;
                        ApplyPoll(res);
                    }));
                }
                catch (Exception) { pollBusy = false; }
            });
        }

        private void ApplyPoll(Dictionary<string, object> r)
        {
            bool wasUp = serverUp;
            bool up = r != null && r.ContainsKey("up") && (bool)r["up"];
            if (!up)
            {
                serverUp = false;
            }
            else
            {
                serverUp = true;
                serverVersion = r.ContainsKey("version") ? Convert.ToString(r["version"]) : "";
                if (r.ContainsKey("diag"))
                {
                    telemReachable = r.ContainsKey("telemReachable") && (bool)r["telemReachable"];
                    telemExeFound = r.ContainsKey("telemExe") && (bool)r["telemExe"];
                    telemStoppedByUser = r.ContainsKey("telemStopped") && (bool)r["telemStopped"];
                    gameStatus = r.ContainsKey("status") ? Convert.ToString(r["status"]) : "";
                    updateAvailable = r.ContainsKey("updAvailable") && (bool)r["updAvailable"];
                    updateLatest = r.ContainsKey("updLatest") ? Convert.ToString(r["updLatest"]) : "";
                    updateStatus = r.ContainsKey("updStatus") ? Convert.ToString(r["updStatus"]) : "";
                    updateApplying = (r.ContainsKey("updApplying") && (bool)r["updApplying"])
                        || updateStatus == "downloading" || updateStatus == "extracting" || updateStatus == "applying";
                }
            }

            if (serverUp) startError = null;
            if (up != wasUp && webReady) ShowCurrentView();

            // Demarrage automatique du serveur (lancement de l'application).
            if (!serverUp && wantServerRunning && !startingServer && !stoppingServer
                && (DateTime.UtcNow - lastStartAttempt).TotalSeconds > 15)
            {
                StartServer();
                return;
            }
            UpdateUi();
        }

        /* ===================== Actions ===================== */

        private void StartServer()
        {
            if (startingServer || stoppingServer) return;
            startingServer = true;
            wantServerRunning = true;
            startError = null;
            lastStartAttempt = DateTime.UtcNow;
            UpdateUi();
            if (webReady) ShowCurrentView();

            Task.Run(delegate
            {
                string err = null;
                try
                {
                    if (!IsPingOk(TryRequest("GET", baseUrl + "/api/ping", null, 700)))
                    {
                        string node = Path.Combine(opts.AppDir, "runtime", "node.exe");
                        if (!File.Exists(node)) node = "node.exe";
                        ProcessStartInfo psi = new ProcessStartInfo(node, "server.js");
                        psi.WorkingDirectory = opts.AppDir;
                        psi.UseShellExecute = false;
                        psi.CreateNoWindow = true;
                        try { psi.EnvironmentVariables["PORT"] = opts.Port.ToString(); } catch (Exception) { }
                        Process.Start(psi);
                        bool ok = false;
                        DateTime end = DateTime.UtcNow.AddSeconds(20);
                        while (DateTime.UtcNow < end)
                        {
                            if (IsPingOk(TryRequest("GET", baseUrl + "/api/ping", null, 700))) { ok = true; break; }
                            Thread.Sleep(250);
                        }
                        if (!ok) err = "Le serveur ne répond pas (démarrage impossible). Vérifiez le journal dans Paramètres.";
                    }
                }
                catch (Exception ex)
                {
                    err = "Impossible de démarrer le serveur : " + ex.Message;
                }
                try
                {
                    BeginInvoke((Action)(delegate
                    {
                        startingServer = false;
                        if (err != null) { startError = err; wantServerRunning = false; }
                        UpdateUi();
                        if (webReady) ShowCurrentView();
                        PollTick();
                    }));
                }
                catch (Exception) { startingServer = false; }
            });
        }

        private void StopServer()
        {
            if (stoppingServer || startingServer) return;
            stoppingServer = true;
            wantServerRunning = false;
            startError = null;
            UpdateUi();

            Task.Run(delegate
            {
                TryRequest("POST", baseUrl + "/api/shutdown", "{}", 2500);
                bool stopped = false;
                DateTime end = DateTime.UtcNow.AddSeconds(6);
                while (DateTime.UtcNow < end)
                {
                    if (!IsPingOk(TryRequest("GET", baseUrl + "/api/ping", null, 450))) { stopped = true; break; }
                    Thread.Sleep(200);
                }
                if (!stopped) KillPortProcess(opts.Port);
                try
                {
                    BeginInvoke((Action)(delegate
                    {
                        stoppingServer = false;
                        UpdateUi();
                        if (webReady) ShowCurrentView();
                        PollTick();
                    }));
                }
                catch (Exception) { stoppingServer = false; }
            });
        }

        private static void KillPortProcess(int port)
        {
            // Secours si le serveur ne repond plus a l'arret demande.
            try
            {
                ProcessStartInfo psi = new ProcessStartInfo("netstat", "-ano -p tcp");
                psi.UseShellExecute = false;
                psi.CreateNoWindow = true;
                psi.RedirectStandardOutput = true;
                string output;
                using (Process p = Process.Start(psi)) { output = p.StandardOutput.ReadToEnd(); p.WaitForExit(4000); }
                string suffix = ":" + port;
                foreach (string raw in output.Split('\n'))
                {
                    string line = raw.Trim();
                    if (!line.StartsWith("TCP", StringComparison.OrdinalIgnoreCase)) continue;
                    if (line.IndexOf("LISTENING", StringComparison.OrdinalIgnoreCase) < 0) continue;
                    string[] cols = line.Split(new char[] { ' ', '\t' }, StringSplitOptions.RemoveEmptyEntries);
                    if (cols.Length < 5) continue;
                    if (!cols[1].EndsWith(suffix, StringComparison.Ordinal)) continue;
                    int pid;
                    if (!int.TryParse(cols[cols.Length - 1], out pid) || pid <= 0) continue;
                    ProcessStartInfo kill = new ProcessStartInfo("taskkill", "/F /PID " + pid);
                    kill.UseShellExecute = false;
                    kill.CreateNoWindow = true;
                    using (Process k = Process.Start(kill)) { k.WaitForExit(4000); }
                }
            }
            catch (Exception) { }
        }

        private void ToggleTelemetry()
        {
            if (busyTelemetry || busyInstall || !serverUp) return;
            bool stop = telemReachable;
            busyTelemetry = true;
            UpdateUi();
            Task.Run(delegate
            {
                string resp = stop
                    ? TryRequest("POST", baseUrl + "/api/telemetry/stop", "{}", 12000)
                    : TryRequest("POST", baseUrl + "/api/telemetry/start", "{}", 22000);
                bool ok = false, needInstall = false, parsed = false;
                if (resp != null)
                {
                    try
                    {
                        Dictionary<string, object> d = AsDict(json.DeserializeObject(resp));
                        if (d != null)
                        {
                            parsed = true;
                            ok = DictBool(d, "ok");
                            needInstall = DictBool(d, "needInstall");
                        }
                    }
                    catch (Exception) { }
                }
                try
                {
                    BeginInvoke((Action)(delegate
                    {
                        busyTelemetry = false;
                        UpdateUi();
                        if (!stop && needInstall) { InstallTelemetry(); return; }
                        if (!parsed || !ok)
                        {
                            string msg = stop
                                ? "Impossible d'arrêter la télémétrie. Vérifiez qu'elle n'est pas lancée avec des droits administrateur."
                                : "La télémétrie ne répond pas. Utilisez « Installer / réparer la télémétrie ».";
                            MessageBox.Show(this, msg, "RouteSync", MessageBoxButtons.OK, MessageBoxIcon.Warning);
                        }
                        PollTick();
                    }));
                }
                catch (Exception) { busyTelemetry = false; }
            });
        }

        private void ApplyUpdate()
        {
            if (updateBusy || updateApplying || !serverUp || !updateAvailable) return;
            updateBusy = true;
            UpdateUi();
            Task.Run(delegate
            {
                string resp = TryRequest("POST", baseUrl + "/api/update/apply", "{}", 30000);
                bool ok = false;
                string err = null;
                if (resp != null)
                {
                    try
                    {
                        Dictionary<string, object> d = AsDict(json.DeserializeObject(resp));
                        if (d != null)
                        {
                            ok = DictBool(d, "ok");
                            if (!ok)
                            {
                                err = DictStr(d, "message");
                                if (err.Length == 0) err = DictStr(d, "error");
                            }
                        }
                    }
                    catch (Exception ex) { err = ex.Message; }
                }
                else err = "Pas de réponse du serveur.";
                try
                {
                    BeginInvoke((Action)(delegate
                    {
                        if (!ok)
                        {
                            updateBusy = false;
                            UpdateUi();
                            MessageBox.Show(this, "Mise à jour impossible : " + (err != null && err.Length > 0 ? err : "erreur inconnue"), "RouteSync", MessageBoxButtons.OK, MessageBoxIcon.Warning);
                        }
                        PollTick();
                    }));
                }
                catch (Exception) { updateBusy = false; }
            });
        }

        private void InstallTelemetry()
        {
            if (busyInstall || busyTelemetry) return;
            if (!serverUp)
            {
                MessageBox.Show(this, "Démarrez d'abord le serveur (bouton « Démarrer le serveur »).", "RouteSync", MessageBoxButtons.OK, MessageBoxIcon.Information);
                return;
            }
            if (startingServer || stoppingServer) return;
            busyInstall = true;
            UpdateUi();
            Task.Run(delegate
            {
                string resp = TryRequest("POST", baseUrl + "/api/setup", "{}", 300000);
                bool ok = false;
                StringBuilder sb = new StringBuilder();
                if (resp == null)
                {
                    sb.AppendLine("Pas de réponse du serveur (délai dépassé ou serveur arrêté).");
                }
                else
                {
                    try
                    {
                        Dictionary<string, object> d = AsDict(json.DeserializeObject(resp));
                        if (d != null)
                        {
                            ok = DictBool(d, "ok");
                            object[] steps = d.ContainsKey("steps") ? d["steps"] as object[] : null;
                            sb.AppendLine(ok ? "Installation terminée." : "Installation incomplète :");
                            if (steps != null)
                            {
                                foreach (object so in steps)
                                {
                                    Dictionary<string, object> st = AsDict(so);
                                    if (st == null) continue;
                                    bool stepOk = DictBool(st, "ok");
                                    sb.AppendLine((stepOk ? "OK — " : "ÉCHEC — ") + DictStr(st, "label") + " : " + DictStr(st, "detail"));
                                }
                            }
                            string err = DictStr(d, "error");
                            if (err != null && err.Length > 0) sb.AppendLine("Erreur : " + err);
                        }
                        else sb.AppendLine("Réponse inattendue du serveur.");
                    }
                    catch (Exception ex) { sb.AppendLine("Réponse illisible : " + ex.Message); }
                }
                string summary = sb.ToString().Trim();
                try
                {
                    BeginInvoke((Action)(delegate
                    {
                        busyInstall = false;
                        UpdateUi();
                        MessageBox.Show(this, summary, "RouteSync — télémétrie", MessageBoxButtons.OK, ok ? MessageBoxIcon.Information : MessageBoxIcon.Warning);
                        PollTick();
                    }));
                }
                catch (Exception) { busyInstall = false; }
            });
        }

        private void QuitAll()
        {
            if (quitting) return;
            quitting = true;
            wantServerRunning = false;
            lblHint.Text = "Arrêt en cours…";

            Task.Run(delegate
            {
                try
                {
                    if (serverUp)
                    {
                        if (telemReachable) TryRequest("POST", baseUrl + "/api/telemetry/stop", "{}", 8000);
                        TryRequest("POST", baseUrl + "/api/shutdown", "{}", 3000);
                        DateTime end = DateTime.UtcNow.AddSeconds(6);
                        while (DateTime.UtcNow < end)
                        {
                            if (!IsPingOk(TryRequest("GET", baseUrl + "/api/ping", null, 450))) break;
                            Thread.Sleep(200);
                        }
                    }
                }
                catch (Exception) { }
                try { BeginInvoke((Action)(delegate { tray.Visible = false; Close(); })); } catch (Exception) { }
            });
        }

        /* ===================== Demarrage avec Windows ===================== */

        private static string StartupDir { get { return Environment.GetFolderPath(Environment.SpecialFolder.Startup); } }
        private static string AutostartLink { get { return Path.Combine(StartupDir, "RouteSync.lnk"); } }
        private static string LegacyAutostartFile { get { return Path.Combine(StartupDir, "RouteSync-Server.vbs"); } }

        private static bool AutostartEnabled() { return File.Exists(AutostartLink); }

        private static bool CreateShortcut(string lnk, string target, string args, string workDir)
        {
            try
            {
                Type t = Type.GetTypeFromProgID("WScript.Shell");
                if (t == null) return false;
                object sh = Activator.CreateInstance(t);
                object sc = t.InvokeMember("CreateShortcut", BindingFlags.InvokeMethod, null, sh, new object[] { lnk });
                Type st = sc.GetType();
                st.InvokeMember("TargetPath", BindingFlags.SetProperty, null, sc, new object[] { target });
                st.InvokeMember("Arguments", BindingFlags.SetProperty, null, sc, new object[] { args });
                st.InvokeMember("WorkingDirectory", BindingFlags.SetProperty, null, sc, new object[] { workDir });
                st.InvokeMember("IconLocation", BindingFlags.SetProperty, null, sc, new object[] { target + ",0" });
                st.InvokeMember("Description", BindingFlags.SetProperty, null, sc, new object[] { "RouteSync" });
                st.InvokeMember("Save", BindingFlags.InvokeMethod, null, sc, null);
                return File.Exists(lnk);
            }
            catch (Exception) { return false; }
        }

        private void MigrateLegacyAutostart()
        {
            // Ancien demarrage automatique (serveur seul dans un script) : remplace par
            // l'application elle-meme en arriere-plan, qui demarre serveur + telemetrie.
            // Uniquement l'application installee (pas une copie de developpement).
            try
            {
                string exeDir = Path.GetDirectoryName(Application.ExecutablePath).TrimEnd('\\');
                if (!string.Equals(exeDir, opts.AppDir.TrimEnd('\\'), StringComparison.OrdinalIgnoreCase)) return;
                if (!File.Exists(AutostartLink) && File.Exists(LegacyAutostartFile))
                {
                    if (CreateShortcut(AutostartLink, Application.ExecutablePath, "--tray", opts.AppDir))
                        File.Delete(LegacyAutostartFile);
                }
            }
            catch (Exception) { }
        }

        private void ToggleAutostart()
        {
            try
            {
                if (AutostartEnabled())
                {
                    File.Delete(AutostartLink);
                }
                else
                {
                    if (CreateShortcut(AutostartLink, Application.ExecutablePath, "--tray", opts.AppDir))
                    {
                        if (File.Exists(LegacyAutostartFile)) File.Delete(LegacyAutostartFile);
                    }
                    else
                    {
                        MessageBox.Show(this, "Impossible de créer le raccourci de démarrage.", "RouteSync", MessageBoxButtons.OK, MessageBoxIcon.Warning);
                    }
                }
            }
            catch (Exception ex)
            {
                MessageBox.Show(this, "Démarrage automatique : " + ex.Message, "RouteSync", MessageBoxButtons.OK, MessageBoxIcon.Warning);
            }
            UpdateUi();
        }

        /* ===================== Affichage de l'etat ===================== */

        private void UpdateUi()
        {
            if (lblServer == null) return;

            if (serverUp)
            {
                lblServer.Text = "● Serveur : Démarré" + (serverVersion.Length > 0 ? " (v" + serverVersion + ")" : "");
                lblServer.ForeColor = Green;
                btnServer.Text = stoppingServer ? "Arrêt…" : "Arrêter le serveur";
                btnServer.Enabled = !stoppingServer && !startingServer;

                if (telemReachable)
                {
                    lblTelemetry.Text = "● Télémétrie : Active";
                    lblTelemetry.ForeColor = Green;
                }
                else if (!telemExeFound)
                {
                    lblTelemetry.Text = "● Télémétrie : Non installée";
                    lblTelemetry.ForeColor = Orange;
                }
                else if (telemStoppedByUser)
                {
                    lblTelemetry.Text = "● Télémétrie : Arrêtée";
                    lblTelemetry.ForeColor = Muted;
                }
                else
                {
                    lblTelemetry.Text = "● Télémétrie : Injoignable";
                    lblTelemetry.ForeColor = Red;
                }

                btnTelemetry.Text = telemReachable ? "Arrêter la télémétrie" : (telemExeFound ? "Démarrer la télémétrie" : "Installer la télémétrie");
                btnTelemetry.Enabled = !busyTelemetry && !busyInstall;
                btnInstall.Enabled = !busyInstall;

                if (!telemReachable)
                {
                    lblGame.Text = "● Jeu : —";
                    lblGame.ForeColor = Muted;
                }
                else if (gameStatus == "connected")
                {
                    lblGame.Text = "● Jeu : Connecté";
                    lblGame.ForeColor = Green;
                }
                else if (gameStatus == "paused")
                {
                    lblGame.Text = "● Jeu : En pause";
                    lblGame.ForeColor = Orange;
                }
                else
                {
                    lblGame.Text = "● Jeu : Déconnecté";
                    lblGame.ForeColor = Muted;
                }
            }
            else
            {
                lblServer.Text = startingServer ? "● Serveur : Démarrage…" : "● Serveur : Arrêté";
                lblServer.ForeColor = startingServer ? Orange : Red;
                lblTelemetry.Text = "● Télémétrie : —";
                lblTelemetry.ForeColor = Muted;
                lblGame.Text = "● Jeu : —";
                lblGame.ForeColor = Muted;
                btnServer.Text = startingServer ? "Démarrage…" : "Démarrer le serveur";
                btnServer.Enabled = !startingServer && !stoppingServer;
                btnTelemetry.Text = "Démarrer la télémétrie";
                btnTelemetry.Enabled = false;
                btnInstall.Enabled = false;
            }

            btnInstall.Text = busyInstall ? "Installation en cours…" : "Installer / réparer la télémétrie";

            string shownVersion = serverUp && serverVersion.Length > 0 ? serverVersion : appVersion;
            lblVersion.Text = shownVersion.Length > 0 ? "v" + shownVersion : "";
            string windowTitle = "RouteSync" + (shownVersion.Length > 0 ? " v" + shownVersion : "");
            if (Text != windowTitle) Text = windowTitle;

            bool updBusy = updateBusy || updateApplying;
            if (updBusy)
            {
                btnUpdate.Visible = true;
                btnUpdate.Enabled = false;
                btnUpdate.Text = "Mise à jour en cours…";
            }
            else if (serverUp && updateAvailable && !busyInstall)
            {
                btnUpdate.Visible = true;
                btnUpdate.Enabled = !busyTelemetry;
                btnUpdate.Text = "Mettre à jour" + (updateLatest.Length > 0 ? " (v" + updateLatest + ")" : "");
            }
            else
            {
                btnUpdate.Visible = false;
            }

            if (busyInstall)
            {
                lblHint.Text = "Installation de la télémétrie : acceptez la demande d'autorisation administrateur si elle s'affiche.";
                lblHint.ForeColor = Accent;
            }
            else if (updBusy)
            {
                lblHint.Text = "Mise à jour en cours : RouteSync va se fermer puis se relancer automatiquement.";
                lblHint.ForeColor = Accent;
            }
            else if (!serverUp && !startingServer && startError != null)
            {
                lblHint.Text = startError;
                lblHint.ForeColor = Orange;
            }
            else if (!serverUp && !startingServer)
            {
                lblHint.Text = "Serveur arrêté. Cliquez sur « Démarrer le serveur » pour relancer le GPS.";
                lblHint.ForeColor = Muted;
            }
            else
            {
                lblHint.Text = HintDefaultText;
                lblHint.ForeColor = Muted;
            }

            bool mapActive = view == "map";
            btnCarte.Font = mapActive ? BoldFont : NormFont;
            btnCarte.ForeColor = mapActive ? TextCol : Muted;
            btnParams.Font = mapActive ? NormFont : BoldFont;
            btnParams.ForeColor = mapActive ? Muted : TextCol;

            if (tray != null)
            {
                miServer.Text = serverUp ? "Arrêter le serveur" : "Démarrer le serveur";
                miTelemetry.Text = telemReachable ? "Arrêter la télémétrie" : (telemExeFound ? "Démarrer la télémétrie" : "Installer la télémétrie…");
                miTelemetry.Enabled = serverUp && !busyTelemetry && !busyInstall;
                miInstall.Enabled = serverUp && !busyInstall;
                miUpdate.Visible = btnUpdate.Visible;
                miUpdate.Enabled = btnUpdate.Enabled;
                miUpdate.Text = updBusy ? "Mise à jour en cours…" : ("Mettre à jour" + (updateLatest.Length > 0 ? " (v" + updateLatest + ")" : ""));
                miAutostart.Checked = AutostartEnabled();
                try { tray.Text = "RouteSync" + (shownVersion.Length > 0 ? " v" + shownVersion : "") + " — serveur " + (serverUp ? "démarré" : "arrêté") + ", télémétrie " + (telemReachable ? "active" : "arrêtée"); } catch (Exception) { }
            }

            LayoutAll();
            if (header != null) header.Invalidate();
        }
    }
}
