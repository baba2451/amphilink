# AmphiLink

**Hear a crowded lecture on your own phone, over local Wi-Fi, with no internet and no mobile data.**

In some large public universities in Senegal, students follow lectures from the back of the hall, the steps or the corridor. AmphiLink sends the teacher's voice from a laptop to students' phones through an ordinary Wi-Fi router. Students only need a browser.

Project for [Cosmo Hacks 2026](https://cosmohacks.devpost.com/) (College+ division, theme: Tech for Student & Community Life).

| Teacher | Student |
| --- | --- |
| ![Teacher page](docs/teacher.png) | <img src="docs/student.png" alt="Student page" width="230"> |

## Status

First prototype, started on 25 December 2026.

| Feature | State |
| --- | --- |
| Join with a QR code or a 6-digit code, no account | Works |
| Live voice in the browser | Works, tested in desktop Chrome with a simulated microphone |
| Go back 30 seconds, return to live | Works |
| Anonymous "I can't hear" signal by area of the room | Works |
| Written notes from the teacher | Works |
| Automatic French captions, offline | Not built yet |
| Lecture text to download | Not built yet |
| Test on real phones, a real router and in a real hall | Not done yet |

The interface is in French because it is made for French-speaking classes.

## Run it

You need Node.js 20 or later. Internet is only needed for the installation.

```sh
npm install
npm start
```

1. Connect the teacher's laptop to the router.
2. Open `http://localhost:3000/teacher` on that laptop and click **Démarrer le cours**.
3. Students join the same Wi-Fi and scan the QR code.

If the QR code shows the wrong network address, set `LAN_ADDRESS` before starting. `PORT` changes the port. The laptop's firewall must allow Node.js on the local network.

## How it works

```
microphone -> teacher page (localhost) -> Node.js relay -> Wi-Fi router -> student pages
```

- **The teacher page runs on localhost** because browsers only give access to the microphone on secure pages, and localhost counts as one.
- **Voice is 16 kHz mu-law, 128 kbit/s.** Any phone can decode it with a few lines of JavaScript, even on a plain `http://` local page.
- **Frames last 100 ms**, so many phones do not flood the Wi-Fi with small packets.
- **Replay** uses a 60-second buffer in memory. Each student has their own delay.
- **A slow phone skips frames** and does not slow down the others.

Sound arrives slightly late. It is meant for earphones outside the hall; inside, it would clash with the teacher's real voice.

## Privacy and safety

- Nothing starts before the teacher clicks the button.
- Audio is never written to disk. It is erased after 60 seconds and when the lecture stops.
- No name or account is requested.
- Only the host laptop can act as the teacher. Repeated wrong codes are blocked.
- Traffic is not encrypted by the app itself: use a Wi-Fi network protected with WPA2 or WPA3.

## Tests

```sh
npm test
node scripts/measure-relay.js 30 10
```

The second command simulates listeners on one computer. It measures the relay, not the Wi-Fi network or the phones.

## Team

École Polytechnique de Thiès, Senegal

- Pape Baba SYLLA, Electromechanical Engineering (DIC2)
- Ibrahima POUYE, Computer Science and Telecommunications Engineering (DIC2)

## Use of AI and third-party work

Claude (Anthropic) wrote this first version of the code, its tests and this README, under the team's direction, and helped with the research. The team will review, test and develop it, and will keep this section up to date.

Libraries: [ws](https://github.com/websockets/ws) and [qrcode](https://github.com/soldair/node-qrcode), both under the MIT licence.
