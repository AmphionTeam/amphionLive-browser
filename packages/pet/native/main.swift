// The desktop pet's window. Chrome starts it (native messaging): a small transparent panel above
// everything, which never takes the keyboard away, around pet.html. When Chrome quits it stays on the
// desktop alone; a click opens the browser again, whose new pet takes over from it.
// The program passes messages between Chrome (stdin/stdout, length-prefixed JSON) and the page,
// and moves the window; everything else is the page's.
import AppKit
import WebKit

let maxFrame = 8 * 1024 * 1024
let outLock = NSLock()

func writeFrame(_ json: String) {
    let body = Data(json.utf8)
    // Chrome ends a host that sends it more than 1 MB.
    guard body.count < 1024 * 1024 else { return }
    var size = UInt32(body.count).littleEndian
    var data = Data(bytes: &size, count: 4)
    data.append(body)
    outLock.lock()
    defer { outLock.unlock() }
    data.withUnsafeBytes { raw in
        var sent = 0
        while sent < raw.count {
            let n = write(STDOUT_FILENO, raw.baseAddress! + sent, raw.count - sent)
            if n <= 0 { exit(0) }
            sent += n
        }
    }
}

func readExactly(_ count: Int) -> Data? {
    var data = Data(capacity: count)
    var buffer = [UInt8](repeating: 0, count: 65536)
    while data.count < count {
        let n = read(STDIN_FILENO, &buffer, min(buffer.count, count - data.count))
        if n <= 0 { return nil }
        data.append(buffer, count: n)
    }
    return data
}

/// Where the one pet of this user keeps its lock: the same for every copy of the program, so two
/// copies (an installed one and another) are still one pet. The test build has a lock of its own.
func lockFolder(_ folder: URL) -> URL {
    #if PET_TEST
    return folder
    #else
    let dir = FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent("Library/Application Support/LittleA", isDirectory: true)
    try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
    return dir
    #endif
}

var lockFd: Int32 = -1

/// One pet per user of the Mac. An earlier one may still be ending (the extension was reloaded), or be
/// staying on the desktop after Chrome quit: that one is asked to go.
func takeLock(_ folder: URL) -> Bool {
    if lockFd < 0 { lockFd = open(folder.appendingPathComponent("pet.lock").path, O_CREAT | O_RDWR, 0o600) }
    if lockFd < 0 { return true }
    for i in 0..<30 {
        if flock(lockFd, LOCK_EX | LOCK_NB) == 0 { return true }
        if i == 0, let alone = alonePet(folder) { kill(alone, SIGTERM) }
        usleep(100_000)
    }
    return false
}

func releaseLock() {
    if lockFd >= 0 { flock(lockFd, LOCK_UN) }
}

/// The browser this pet belongs to: the nearest app among the processes above it (Chrome itself, or
/// what the test puts in between).
func browserProcess() -> (pid_t, URL)? {
    var pid = getppid()
    for _ in 0..<6 {
        guard pid > 1 else { return nil }
        if let app = NSRunningApplication(processIdentifier: pid), let url = app.bundleURL { return (pid, url) }
        var info = proc_bsdinfo()
        guard proc_pidinfo(pid, PROC_PIDTBSDINFO, 0, &info, Int32(MemoryLayout<proc_bsdinfo>.size)) > 0 else { return nil }
        pid = pid_t(info.pbi_ppid)
    }
    return nil
}

/// The pet staying on after Chrome quit, if one does: its pid, when that is still a pet.
func alonePet(_ folder: URL) -> pid_t? {
    guard let text = try? String(contentsOf: folder.appendingPathComponent("pet.alone"), encoding: .utf8), let pid = pid_t(text.trimmingCharacters(in: .whitespacesAndNewlines)),
          pid > 1, pid != getpid(), kill(pid, 0) == 0 else { return nil }
    // A pid is reused: only a program of this name is asked to go.
    var path = [CChar](repeating: 0, count: 4096)
    guard proc_pidpath(pid, &path, UInt32(path.count)) > 0, String(cString: path).hasSuffix("/xiaoan-pet") else { return nil }
    return pid
}

// The mouse and the screens. The test build moves a mouse of its own and has screens this Mac has not.
#if PET_TEST
var testMouse: NSPoint?
var testDown = false
var testScreens: [(frame: NSRect, area: NSRect)]?
func mouseAt() -> NSPoint { testMouse ?? NSEvent.mouseLocation }
func buttonDown() -> Bool { testMouse != nil ? testDown : NSEvent.pressedMouseButtons & 1 != 0 }
#else
func mouseAt() -> NSPoint { NSEvent.mouseLocation }
func buttonDown() -> Bool { NSEvent.pressedMouseButtons & 1 != 0 }
#endif
/// Each screen and the part of it without the menu bar and the Dock; the main one first.
func screens() -> [(frame: NSRect, area: NSRect)] {
    #if PET_TEST
    if let some = testScreens { return some }
    #endif
    let all = NSScreen.screens
    let main = NSScreen.main ?? all.first
    return (all.filter { $0 == main } + all.filter { $0 != main }).map { ($0.frame, $0.visibleFrame) }
}

final class PetPanel: NSPanel {
    override var canBecomeKey: Bool { false }
    override var canBecomeMain: Bool { false }
}

final class PetWeb: WKWebView {
    // The first click counts, though another program is in front.
    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
    /// Where the button went down: the page says only later that it is a drag.
    var pressedAt: NSPoint?
    override func mouseDown(with event: NSEvent) {
        pressedAt = mouseAt()
        super.mouseDown(with: event)
    }
}

final class Pet: NSObject, NSApplicationDelegate, WKScriptMessageHandler, WKNavigationDelegate {
    let folder: URL
    var panel: PetPanel!
    var web: PetWeb!
    /// The avatar's box on the screen: what stays in place while the window grows and shrinks.
    var home = NSRect(x: 0, y: 0, width: 100, height: 100)
    var size = NSSize(width: 100, height: 100)
    var boxes: [NSRect] = []
    var side = "right", stack = "above"
    var dragging: Timer?
    var ready = false
    var waiting: [String] = []
    /// What started it, to open again from the desktop when it has quit.
    let parent = getppid()
    let browser: URL? = aloneFrom.map { URL(fileURLWithPath: $0) } ?? NSRunningApplication(processIdentifier: getppid())?.bundleURL
    var alone = false
    #if PET_TEST
    let defaults = UserDefaults(suiteName: "com.amphionlive.littlea.pet.test") ?? .standard
    #else
    let defaults = UserDefaults(suiteName: "com.amphionlive.littlea.pet") ?? .standard
    #endif

    init(folder: URL) { self.folder = folder }

    func applicationDidFinishLaunching(_: Notification) {
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .nonPersistent()
        config.userContentController.add(self, name: "pet")
        panel = PetPanel(contentRect: home, styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
        panel.isOpaque = false
        panel.backgroundColor = .clear
        panel.hasShadow = false
        panel.level = .floating
        panel.hidesOnDeactivate = false
        panel.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .stationary, .ignoresCycle]
        panel.title = "AmphionLive"
        web = PetWeb(frame: NSRect(origin: .zero, size: home.size), configuration: config)
        web.navigationDelegate = self
        web.autoresizingMask = [.width, .height]
        web.setValue(false, forKey: "drawsBackground")
        panel.contentView = web
        #if PET_TEST
        // A locked screen hides every window, and WebKit rests a page nobody can see; the test goes on.
        let occlusion = NSSelectorFromString("_setWindowOcclusionDetectionEnabled:")
        if web.responds(to: occlusion) { unsafeBitCast(web.method(for: occlusion), to: (@convention(c) (AnyObject, Selector, Bool) -> Void).self)(web, occlusion, false) }
        #endif

        home.origin = cornerOrigin()
        // Where her feet were (the middle: an avatar of another size grows from it). Before 0.6.24 the left edge was kept.
        if let cx = defaults.object(forKey: "cx") as? Double, let y = defaults.object(forKey: "y") as? Double { home.origin = NSPoint(x: cx - home.width / 2, y: y) }
        else if let x = defaults.object(forKey: "x") as? Double, let y = defaults.object(forKey: "y") as? Double { home.origin = NSPoint(x: x, y: y) }
        settle()
        NotificationCenter.default.addObserver(forName: NSApplication.didChangeScreenParametersNotification, object: nil, queue: .main) { [weak self] _ in self?.settle() }
        // Clicks beside what is drawn go to whatever is behind.
        NSEvent.addGlobalMonitorForEvents(matching: [.mouseMoved, .leftMouseDragged]) { [weak self] _ in self?.letThrough() }
        NSEvent.addLocalMonitorForEvents(matching: [.mouseMoved]) { [weak self] event in self?.letThrough(); return event }

        guard let html = try? String(contentsOf: folder.appendingPathComponent("pet.html"), encoding: .utf8) else { exit(2) }
        web.loadHTMLString(html, baseURL: nil)
        #if PET_TEST
        if testFaint { panel.alphaValue = 0.02 }
        #endif
        panel.orderFrontRegardless()
        // Started alone (Chrome had quit): nothing to read, it waits for a click.
        if aloneFrom != nil { return }
        Thread.detachNewThread { [weak self] in
            while let head = readExactly(4) {
                let count = Int(UInt32(head[0]) | UInt32(head[1]) << 8 | UInt32(head[2]) << 16 | UInt32(head[3]) << 24)
                guard count <= maxFrame, let body = readExactly(count), let json = String(data: body, encoding: .utf8) else { break }
                DispatchQueue.main.async {
                    #if PET_TEST
                    if self?.test(json) == true { return }
                    #endif
                    self?.deliver(json)
                }
            }
            DispatchQueue.main.async { self?.chromeGone() } // Chrome, or the extension, is gone
        }
        // Opened from the desktop a moment ago: the click goes on into a conversation.
        let wake = lockFolder(folder).appendingPathComponent("pet.wake")
        if let at = (try? FileManager.default.attributesOfItem(atPath: wake.path))?[.modificationDate] as? Date {
            try? FileManager.default.removeItem(at: wake)
            if Date().timeIntervalSince(at) < 90 { wakeOnJoin = true }
        }
    }
    var wakeOnJoin = false

    /// Chrome let go of it: Chrome ends the program within two seconds, quitting or not. A copy of its
    /// own, out of Chrome's reach, finds out which it was: it stays on the desktop only when Chrome quit.
    func chromeGone() {
        panel.orderOut(nil)
        releaseLock()
        guard let path = Bundle.main.executablePath ?? CommandLine.arguments.first, let (pid, app) = browserProcess() else { exit(0) }
        var attr: posix_spawnattr_t?
        posix_spawnattr_init(&attr)
        // POSIX_SPAWN_SETSID: not in Chrome's process group; POSIX_SPAWN_CLOEXEC_DEFAULT: none of Chrome's pipes held open.
        posix_spawnattr_setflags(&attr, Int16(0x0400 | 0x4000))
        var files: posix_spawn_file_actions_t?
        posix_spawn_file_actions_init(&files)
        posix_spawn_file_actions_addopen(&files, 0, "/dev/null", O_RDONLY, 0)
        posix_spawn_file_actions_addopen(&files, 1, "/dev/null", O_WRONLY, 0)
        posix_spawn_file_actions_addopen(&files, 2, "/dev/null", O_WRONLY, 0)
        let args = [path, "--after", String(pid), app.path]
        var cargs: [UnsafeMutablePointer<CChar>?] = args.map { strdup($0) } + [nil]
        var child: pid_t = 0
        _ = posix_spawn(&child, path, &files, &attr, &cargs, environ)
        for arg in cargs { free(arg) }
        exit(0)
    }

    func beAlone() {
        alone = true
        try? String(getpid()).write(to: lockFolder(folder).appendingPathComponent("pet.alone"), atomically: true, encoding: .utf8)
        let name = browser.flatMap { Bundle(url: $0)?.object(forInfoDictionaryKey: "CFBundleName") as? String } ?? "Chrome"
        if ready { web.callAsyncJavaScript("petAlone(name)", arguments: ["name": name], in: nil, in: .page) }
        panel.orderFrontRegardless()
    }

    /// Opens the browser it came from; that one's pet takes over and begins the conversation.
    func openBrowser() {
        try? Data().write(to: lockFolder(folder).appendingPathComponent("pet.wake"))
        #if PET_TEST
        // Tests do not open the browser of whoever uses this Mac.
        try? Data().write(to: lockFolder(folder).appendingPathComponent("pet.opened"))
        #else
        let chrome = browser ?? NSWorkspace.shared.urlForApplication(withBundleIdentifier: "com.google.Chrome")
        guard let app = chrome else { return }
        // A new instance: another Chrome may still run (one a test tool started, with a profile of its
        // own), and a plain open only brings that one forward. Chrome hands a second start to the one
        // already on the person's profile, so this never doubles it.
        let config = NSWorkspace.OpenConfiguration()
        config.createsNewApplicationInstance = true
        NSWorkspace.shared.openApplication(at: app, configuration: config) { _, _ in }
        #endif
    }

    func deliver(_ json: String) {
        guard ready else { waiting.append(json); return }
        web.callAsyncJavaScript("petReceive(json)", arguments: ["json": json], in: nil, in: .page)
    }

    func webView(_: WKWebView, didFinish _: WKNavigation!) {
        ready = true
        tellSide()
        if aloneFrom != nil && !alone { beAlone() }
        if wakeOnJoin { web.callAsyncJavaScript("petWakeOnJoin()", arguments: [:], in: nil, in: .page) }
        for json in waiting { deliver(json) }
        waiting = []
    }
    func webViewWebContentProcessDidTerminate(_: WKWebView) { exit(3) }
    /// Its own page and nothing else.
    func webView(_: WKWebView, decidePolicyFor action: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        decisionHandler(action.request.url?.absoluteString == "about:blank" ? .allow : .cancel)
    }

    func userContentController(_: WKUserContentController, didReceive message: WKScriptMessage) {
        guard let m = message.body as? [String: Any], let type = m["t"] as? String else { return }
        switch type {
        case "rpc": if let json = m["json"] as? String { writeFrame(json) }
        case "fit": fit(m)
        case "drag": drag()
        case "quit": exit(0)
        case "open": openBrowser()
        case "home": goHome()
        default: break
        }
    }

    func number(_ v: Any?) -> Double { (v as? NSNumber)?.doubleValue ?? 0 }

    func fit(_ m: [String: Any]) {
        let w = min(max(number(m["w"]), 40), 400), h = min(max(number(m["h"]), 40), 800)
        let aw = min(max(number(m["aw"]), 40), 200), ah = min(max(number(m["ah"]), 40), 200)
        size = NSSize(width: w, height: h)
        // A different avatar grows from its feet.
        if aw != home.width || ah != home.height { home = NSRect(x: home.midX - aw / 2, y: home.minY, width: aw, height: ah) }
        boxes = ((m["boxes"] as? [[NSNumber]]) ?? []).filter { $0.count == 4 }.map { NSRect(x: $0[0].doubleValue, y: $0[1].doubleValue, width: $0[2].doubleValue, height: $0[3].doubleValue) }
        place()
    }

    func place() {
        let x = side == "right" ? home.maxX - size.width : home.minX
        let y = stack == "above" ? home.minY : home.maxY - size.height
        let frame = NSRect(x: x.rounded(), y: y.rounded(), width: size.width, height: size.height)
        if panel.frame != frame { panel.setFrame(frame, display: true) }
        letThrough()
    }

    /// Keeps it on a screen, and lets it open towards the inside.
    /// The bottom right corner of the main screen, where it starts.
    func cornerOrigin() -> NSPoint {
        let screen = screens().first?.area ?? NSRect(x: 0, y: 0, width: 1200, height: 800)
        return NSPoint(x: screen.maxX - home.width - 24, y: screen.minY + 24)
    }

    /// Back to the corner it started in (found again when it was on a screen nobody looks at).
    func goHome() {
        for key in ["cx", "x", "y"] { defaults.removeObject(forKey: key) }
        home.origin = cornerOrigin()
        settle()
        panel.orderFrontRegardless()
    }

    func settle() {
        let center = NSPoint(x: home.midX, y: home.midY)
        let all = screens()
        guard let area = (all.first(where: { $0.frame.contains(center) }) ?? all.first)?.area else { return }
        home.origin.x = min(max(home.minX, area.minX), area.maxX - home.width)
        home.origin.y = min(max(home.minY, area.minY), area.maxY - home.height)
        side = home.maxX - area.minX < 340 ? "left" : "right"
        stack = area.maxY - home.minY < 420 && home.maxY - area.minY > area.maxY - home.minY ? "below" : "above"
        tellSide()
        place()
    }

    func tellSide() {
        guard ready else { return }
        web.callAsyncJavaScript("petSide(side, stack)", arguments: ["side": side, "stack": stack], in: nil, in: .page)
    }

    /// Follows the mouse until the button is let go.
    func drag() {
        guard dragging == nil else { return }
        let start = web.pressedAt ?? mouseAt(), from = home.origin
        dragging = Timer.scheduledTimer(withTimeInterval: 1.0 / 60, repeats: true) { [weak self] timer in
            guard let self = self else { return timer.invalidate() }
            if !buttonDown() {
                timer.invalidate()
                self.dragging = nil
                self.settle()
                self.defaults.set(Double(self.home.midX), forKey: "cx")
                self.defaults.set(Double(self.home.minY), forKey: "y")
                self.defaults.removeObject(forKey: "x")
                return
            }
            let now = mouseAt()
            self.home.origin = NSPoint(x: from.x + now.x - start.x, y: from.y + now.y - start.y)
            self.place()
        }
    }

    #if PET_TEST
    /// Only in the build scripts/e2e-pet.mjs makes: real mouse events in its own window, and pictures of it.
    func test(_ json: String) -> Bool {
        guard let m = (try? JSONSerialization.jsonObject(with: Data(json.utf8))) as? [String: Any], let name = m["test"] as? String else { return false }
        switch name {
        case "click":
            let at = NSPoint(x: number(m["x"]), y: panel.frame.height - number(m["y"]))
            let right = m["right"] as? Bool == true
            for type: NSEvent.EventType in right ? [.rightMouseDown, .rightMouseUp] : [.leftMouseDown, .leftMouseUp] {
                if let e = NSEvent.mouseEvent(with: type, location: at, modifierFlags: [], timestamp: ProcessInfo.processInfo.systemUptime, windowNumber: panel.windowNumber, context: nil, eventNumber: 0, clickCount: 1, pressure: 1) { panel.sendEvent(e) }
            }
        case "press":
            // The button of that name, by a real click in the middle of it.
            web.callAsyncJavaScript("const b=[...document.querySelectorAll('button')].find(b=>b.textContent===label&&b.offsetParent);if(!b)return null;const r=b.getBoundingClientRect();return [r.left+r.width/2,r.top+r.height/2]", arguments: ["label": m["label"] as? String ?? ""], in: nil, in: .page) { result in
                if case .success(let value) = result, let p = value as? [NSNumber] { _ = self.test("{\"test\":\"click\",\"x\":\(p[0]),\"y\":\(p[1])}") }
            }
        case "shot":
            web.takeSnapshot(with: nil) { image, _ in
                if let tiff = image?.tiffRepresentation, let rep = NSBitmapImageRep(data: tiff) { try? rep.representation(using: .png, properties: [:])?.write(to: URL(fileURLWithPath: m["path"] as? String ?? "")) }
            }
        case "mouse":
            // Its own mouse: where it is on the screen, and what it does there.
            let at = NSPoint(x: number(m["x"]), y: number(m["y"]))
            testMouse = at
            let act = m["act"] as? String ?? "move"
            if act == "down" { testDown = true }
            if act == "up" { testDown = false }
            // While the button is down the window that got it keeps the mouse; else one that lets clicks through gets none.
            if act == "move" && !testDown { letThrough() }
            if testDown || act == "up" || !panel.ignoresMouseEvents {
                let type: NSEvent.EventType = act == "down" ? .leftMouseDown : act == "up" ? .leftMouseUp : testDown ? .leftMouseDragged : .mouseMoved
                if let e = NSEvent.mouseEvent(with: type, location: NSPoint(x: at.x - panel.frame.minX, y: at.y - panel.frame.minY), modifierFlags: [], timestamp: ProcessInfo.processInfo.systemUptime, windowNumber: panel.windowNumber, context: nil, eventNumber: 0, clickCount: 1, pressure: 1) { panel.sendEvent(e) }
            }
        case "screens":
            // [x, y, w, h] of each, the main one first; a menu bar of 25 on top of every one.
            testScreens = (m["list"] as? [[NSNumber]]).map { $0.map { r in
                let f = NSRect(x: r[0].doubleValue, y: r[1].doubleValue, width: r[2].doubleValue, height: r[3].doubleValue)
                return (f, NSRect(x: f.minX, y: f.minY, width: f.width, height: f.height - 25))
            } }
            settle()
        case "move":
            home.origin = NSPoint(x: number(m["x"]), y: number(m["y"]))
            settle()
        case "state":
            writeFrame("{\"test\":\"state\",\"key\":\(panel.isKeyWindow),\"active\":\(NSApp.isActive),\"level\":\(panel.level.rawValue),\"through\":\(panel.ignoresMouseEvents),\"pid\":\(ProcessInfo.processInfo.processIdentifier),\"dragging\":\(dragging != nil),\"side\":\"\(side)\",\"stack\":\"\(stack)\",\"frame\":[\(panel.frame.minX),\(panel.frame.minY),\(panel.frame.width),\(panel.frame.height)],\"home\":[\(home.minX),\(home.minY),\(home.width),\(home.height)]}")
        default: return false
        }
        return true
    }
    #endif

    func letThrough() {
        guard dragging == nil else { return }
        let mouse = mouseAt(), frame = panel.frame
        let point = NSPoint(x: mouse.x - frame.minX, y: frame.maxY - mouse.y)
        let through = !(frame.contains(mouse) && boxes.contains { $0.insetBy(dx: -2, dy: -2).contains(point) })
        if panel.ignoresMouseEvents != through { panel.ignoresMouseEvents = through }
    }
}

signal(SIGPIPE, SIG_IGN)
/// Started by a pet Chrome let go of: `--after <browser pid> <browser app>`. It waits, unseen, for
/// that browser to end; when it does not end, the pet was switched off or reloaded and this ends.
let aloneFrom: String? = {
    let args = CommandLine.arguments
    guard let i = args.firstIndex(of: "--after"), i + 2 < args.count, let browserPid = pid_t(args[i + 1]) else { return nil }
    var waited = 0.0
    while kill(browserPid, 0) == 0 {
        if waited >= 20 { exit(0) }
        usleep(200_000)
        waited += 0.2
    }
    #if PET_TEST
    if ProcessInfo.processInfo.environment["PET_TEST_ALONE"] == nil { exit(0) }
    #endif
    return args[i + 2]
}()
if aloneFrom == nil && isatty(STDIN_FILENO) != 0 {
    FileHandle.standardError.write(Data("AmphionLive 桌面宠物由 Chrome 启动：在 AmphionLive 的设置里打开「桌面宠物」。\n".utf8))
    exit(1)
}
let folder = URL(fileURLWithPath: Bundle.main.executablePath ?? CommandLine.arguments[0]).resolvingSymlinksInPath().deletingLastPathComponent()
#if PET_TEST
// The test build is barely there: tests run while someone uses this Mac.
let testFaint = ProcessInfo.processInfo.environment["PET_TEST_VISIBLE"] == nil
#endif
guard takeLock(lockFolder(folder)) else {
    if aloneFrom != nil { exit(0) }
    writeFrame("{\"jsonrpc\":\"2.0\",\"method\":\"x-xiaoan.pet/elsewhere\"}")
    exit(0)
}
let app = NSApplication.shared
app.setActivationPolicy(.accessory)
let pet = Pet(folder: folder)
app.delegate = pet
app.run()
