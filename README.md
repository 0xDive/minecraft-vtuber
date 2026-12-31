# Minecraft VTuber Engine

Webcam face and arm tracking that drives a 3D voxel model built from any Minecraft skin. It runs in your browser from a
small local server, and works **fully offline** after the first install: the tracking models and engine are stored in the
project folder, and your webcam and mic are processed on your computer.

This version builds on [Niam's Minecraft VTuber](https://github.com/niam-n/minecraft-vtuber) under the [MIT license](LICENSE).
It adds a Bun server, a LAN overlay for OBS on a second PC, and adaptive arm tracking with wrist recovery.

*NOT AN OFFICIAL MINECRAFT PRODUCT. NOT APPROVED BY OR ASSOCIATED WITH MOJANG OR MICROSOFT.*

## Images
<img width="92" height="80" alt="image" src="https://github.com/user-attachments/assets/fd60c484-dc3f-41b7-8514-1bd04814c425" />
<img width="120" height="80" alt="image" src="https://github.com/user-attachments/assets/eafa9cbd-6fe8-44a0-8ac4-7f2d9d412561" />
<img width="60" height="80" alt="image" src="https://github.com/user-attachments/assets/b40a3961-f3f7-4953-ab58-ebafadf1cfad" />
<img width="120" height="80" alt="image" src="https://github.com/user-attachments/assets/14dfa413-58ae-456d-98e7-da8efba5872e" />
<img width="120" height="80" alt="image" src="https://github.com/user-attachments/assets/0592ae00-1aea-41c3-95f1-8f397b822f93" />



<img width="2529" height="1350" alt="image" src="https://github.com/user-attachments/assets/a177f481-4ecb-45d1-bc90-542a954ee5c8" />




## Installation

### Requirements
- **[Bun](https://bun.sh/)** for installing dependencies and running the local server. Check with `bun --version`.
- **Google Chrome or Microsoft Edge.** Other browsers haven't been tested.
- **A webcam.** A **microphone** is optional, for mouth movement.
- **An internet connection for the first install**, to download the libraries and the tracking models. After that it runs offline.

### Steps
1. **Get the code.** Clone the repository, or download it as a ZIP and extract it somewhere, for example `Documents\Minecraft VTuber`.
   ```
   git clone https://github.com/0xDive/minecraft-vtuber.git "Minecraft VTuber"
   cd "Minecraft VTuber"
   ```
2. **Install** the libraries (three.js, MediaPipe and lil-gui go into `node_modules/`) and the tracking models (into `models/`):
   ```
   bun install
   ```
   On Windows you can skip this step, because `start.bat` runs it automatically every time it starts. Models already in
   `models/` aren't downloaded again.

### Running it
- **Windows:** double-click **`start.bat`**. It starts the server and opens the app in its own Chrome or Edge window. That window keeps running at full speed when a fullscreen game covers it (see *Fullscreen games* below). It uses its own browser profile, stored in `data/browser`, so the first time it asks again for camera and mic permission.
- **Any system:** run `bun start`, then open http://localhost:8417.

Keep the terminal window open while you use the app, and press Ctrl+C in it to stop. The first time you start the webcam and microphone, the browser asks for permission. Click **Allow**.

You must open the page through the server. Opening `index.html` directly won't work, because browsers only allow webcam access on `localhost` or `https`.

### Updating
Pull or download the new version, run `bun install` again, then restart. Your settings, skin, painted faces and background are kept.

### Troubleshooting
- **`EADDRINUSE` error when starting:** another copy is probably already running (or the MC Skin VTuber Studio app), so close it. Or use a different port: `PORT=9000 bun start` (macOS/Linux) or `set PORT=9000 && bun start` (Windows Command Prompt).
- **Webcam permission denied:** click the camera icon in the address bar, allow the camera and the microphone, then reload.
- **Webcam is black or won't start:** another app (OBS, Discord, Zoom, Teams) may be using it. Close that app, or in OBS use the overlay instead of capturing the webcam directly.
- **"Face tracking failed to load":** the models aren't in `models/`. Connect to the internet and run `bun install` again.
- **Fullscreen games (e.g. Minecraft) stop the tracking:** when a window is covered, Windows tells the browser it's hidden, and the browser slows down or pauses that page, including the webcam. Open the app with `start.bat`, whose window is launched with that turned off. If you open the app in a normal browser tab instead, put it on a second monitor, or play in windowed or borderless mode. If Windows or another app does switch the webcam off, the app reconnects to it by itself.
- **Low FPS:** turn on *Performance → Show FPS counter* and try *Fast preset*, and make sure hardware acceleration is on in your browser settings.

## Using it
- **Skin:** drag a skin PNG onto the page or use *Upload skin PNG*. 64×64, legacy 64×32 and HD skins all work, and slim
  arms are detected automatically. Transparent pixels show as holes, on both layers. Minecraft draws the inner layer solid, so
  if a skin gets holes it shouldn't have, turn off *Model → Transparent pixels*.
- **Cape:** *Cape → Choose cape…* opens a menu of the official capes (Migrator, Vanilla, MINECON, Mojang and more) with previews and a search box. *Upload cape PNG…* uses your own: 64×32 (vanilla layout) and HD multiples, 46×22 (OptiFine) and 22×17 all work. *Hang angle* and *Swing* control how the cape sits and how much it swings when you turn. **The official cape list needs an internet connection**: capes are downloaded from Mojang's servers the first time you pick or preview them and cached in `data/capes/`, so ones you've used keep working offline. Offline, the menu still opens straight away and shows cached capes. **Uploaded capes work fully offline.** Dropping a 46×22 or 22×17 cape PNG onto the page works too; a 64×32 cape is the same size as an old-style skin, so use *Upload cape PNG…* for those.
- **Tracking:** press **Start webcam**, look straight at the camera with both shoulders visible, then press **Calibrate** (or **C**). Adjust **Arm & hand tracking → Shoulder tracking** to blend measured shoulder turns and tilt with head-follow motion. At zero the torso follows the original head and lean controls. If a hand leaves the frame, the visible elbow can still guide the arm.
- **Wrist assist** under **Arm & hand tracking** uses a separate hand detector when the body tracker loses a wrist. Keep both shoulders in frame for scale. A green ring in the camera preview marks a recovered wrist. This guides the arm without animating individual fingers. Only the webcam PC runs the detector. OBS receives the avatar pose.
- **Straight arms:** **Arm & hand tracking → Straight arms (no twist)** is on by default for webcam tracking and idle animation. It ignores palm rotation. Choose **Straight arm points at → Shoulder -> elbow** for a close crop where wrists are rarely visible. Preset gestures can still bend elbows. Disable **Model → Bendable elbows** to keep those straight too.
- **Bending arms:** turn off **Straight arms (no twist)** and enable **Model → Bendable elbows**. Adjust **Max elbow bend (°)** (default 95°). The joint only flexes forward. **Follow palm rotation** has a limited effect near extension and leaves the elbow hinge intact.
- **Faces:** *Expressions → Open face editor* paints the face for *Normal*, *Eyes closed*, *Talking* and *Loud*.
- **Face designer:** *Expressions → Open face designer* builds a Story Mode-style face from separate parts: eyes, pupils
  that follow where you look, a closed eye, eyebrows that rise and lower with yours, and a mouth that smiles, frowns and
  opens as you talk (built from settings, or painted shapes). Each part has its own pixel grid; drag it into place on the
  face and scroll to resize it. New setups start with it on (the default design is made for the default skin); turn off
  *Use designed eyes* or *Use designed mouth* to go back to the simple eyes (blink) or mouth (talking faces); mix them
  freely, e.g. designed eyes with the simple mouth. Settings saved by older versions keep it off.
- **One eye:** if you have one eye, set *Accessibility → Eye tracking* to *My left eye only* or *My right eye only* (your own
  side, whether or not *Mirror* is on). That eye then drives blinks and pupils for both of the avatar's eyes, and the other
  side of your face is ignored for them. Press **Calibrate** again after changing it.
- **Text size:** *Accessibility → Text size* zooms the settings panel.
- **Mouth:** *Mouth (mic + face)* picks whether the mic, your mouth, or both open it.
- **Nametag:** *Nametag → Show nametag* puts a Minecraft-style name above the head ("Player" until you type a *Name*).
  *Attach mode* makes it face the camera, turn with the head, or sit fixed on the head in 3D. *Text sharpness* only changes
  how crisp the text is; use *Size* to make it bigger.
- **Hair motion:** *Model → Hair motion* (on by default) lets the head's outer layer hang from the top of the head and trail a little
  behind when you turn or nod. *Hair motion amount* sets how far.
- **Background:** upload an image or a looping video, or use a colour or green screen.
- **Settings search:** type in the search box at the top of the panel to find a setting.
- **H** hides all UI. Drag to orbit, scroll to zoom, right-drag to pan.

## Getting the model into your stream or call
1. **OBS / Streamlabs Browser Source (recommended, transparent):** *Sources → + → Browser*, URL
   `http://localhost:8417/overlay`, width/height = your canvas (e.g. 1920 × 1080). Leave *Shutdown source when not
   visible* and *Refresh browser when scene becomes active* unchecked. The control page's *OBS* section then shows
   **1 connected**. Keep the control page running while you stream: it does the tracking.
2. **Output window, for anything that captures windows** (OBS Window Capture, Discord or Zoom screen share): in the
   *OBS* section, click **Open output window**. It shows only the model, on green, and follows the main window live.
   In OBS, add a **Chroma Key** filter to remove the green.
3. **Discord / Zoom / Teams as your camera, through OBS Virtual Camera:** set up option 1 in an OBS scene, click
   **Start Virtual Camera** in OBS, then pick **OBS Virtual Camera** as your camera in Discord (*Settings → Voice & Video*)
   or Zoom. The call shows the whole OBS scene, so add a background behind the model in OBS.

Settings, skin, painted faces and background are stored by the server in `data/`, which is how the OBS overlay (with its
own browser storage) gets them. Use *Save / load files* to export everything to a file, or to move your setup to or from
the MC Skin VTuber Studio app.

### OBS on a second PC

1. On the webcam PC, run `bun start` or open `start.bat`. Open http://localhost:8417, start tracking and keep the control page open.
2. Under **OBS (Browser Source)** choose **Copy LAN overlay** for the IP address on the same network as the OBS PC.
3. On the second PC, paste the complete link (including `#lan=…`) into an OBS Browser Source. No installation or webcam permission is needed there. Check the connected count on the first PC.

The second PC renders the avatar from movement data, settings, skin, cape and background. Webcam frames and microphone audio stay on the first PC. Add audio separately in OBS if needed.

Use a trusted private network. HTTP and WebSocket traffic are unencrypted. Keep the link private and allow incoming TCP on the server port (default 8417) only on your private network. Do not forward the port to the internet. If the IP changes, copy the link again. To revoke old links, stop the server, delete `data/overlay.key` and restart.

LAN sharing uses private IPv4 addresses (10.x, 172.16–31.x or 192.168.x). If no link appears, check the network connection and restart the server. Set `LAN=0` before starting to use localhost only.

### Tracking performance

Enable **Performance → Show FPS counter** to compare rendered frames, processed webcam frames and the reported camera rate. Face, Body and Hands show the selected MediaPipe delegate and processing time. On supported browsers, separate workers run the models in parallel, using GPU acceleration when available and CPU for detected software WebGL. Each model has at most one frame in flight.

Wrist assist runs less often when both wrists are clearly visible. It is enabled by default on desktop. **Performance → Fast preset (slower PCs)** turns it off. If the optional hand model is missing, run `bun install` while online, then reload the control page. Standard arm tracking works without it.

**OBS → LAN motion buffer (ms)** adds a short playback delay on the second PC so the overlay can interpolate between updates. The default is 20 ms. Try 35–50 ms on uneven Wi-Fi, or 0 for minimum latency. The same-PC overlay always uses the latest update.

For faster motion, try **Inputs → Webcam frame rate → 60 fps**. If tracking falls behind, use 640×480 and run arm tracking every second frame. Lowering the control page render cap leaves tracking and OBS updates running independently of that cap. The overlay still respects the configured render cap.

## Development
`bun run check` runs the tests (poses, overlay relay, face tracking sides, follow camera).

## Files
- `server.js`: local server. It serves the page, stores shared state in `data/` and relays tracking to the OBS overlay
- `src/`: the page (tracking, model, face designer, UI)
- `src/cape.js` / `src/capepicker.js` / `src/capes.json`: cape loading, the cape menu and the built-in list of official capes
- `scripts/get-models.js`: downloads the tracking models into `models/` (run by `bun install`)
- `scripts/check-*.mjs`: the tests
- `start.bat`: Windows launcher (installs, starts the server, opens the full-speed browser window)
- `src/fonts/Monocraft.ttf`: the nametag's Minecraft-style font, [Monocraft](https://github.com/IdreesInc/Monocraft) by Idrees
  Hassan, under the SIL Open Font License 1.1 (`src/fonts/Monocraft-LICENSE.txt`)
