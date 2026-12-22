# Studio (Labs)

Studio puts five creative apps right next to your threads: **PhotoCraft** for photos and raster art, **VectorCraft** for vector illustration, **FigCraft** for interface design, **FilmCraft** for video editing and **SoundCraft** for audio. Open a file from your project, edit it, and save it straight back, or ask an agent to make the changes for you.

The apps are open-source web builds of the Craft apps. They run in your browser or in the desktop app, kept apart from The Hub so a file you open can't reach your account or your other work.

## Turn it on

Studio is in Labs and off by default. Turn on **Settings → Labs → Studio** for each server you want it on. Everyone who uses that server then sees Studio, and its agents can use it.

## Open an app or a file

- **Open Studio** beside a thread, then pick the app you want.
- **Open a project file** in Studio. It opens in the app that handles it, such as VectorCraft for an `.svg` or FilmCraft for an `.mp4`.

The first time you open an app, The Hub downloads it once to your server, which can take a minute for the larger apps. After that it opens straight away.

Studio stays open in the background when you switch to another tab in the panel, so you can come back to your work where you left it.

## Save to your project

When you opened a file from your project, the app's **Save** writes it back to that file.

Files up to 512 MB save when you're connected directly, on the same machine or over your LAN or Tailscale. Through T3 Connect or another relay, saves are limited to 50 MB.

## The Studio window

Open Studio in its own window for more room. The window starts the app fresh, so save your work in the side panel first; whatever is open there doesn't move across.

## Ask an agent to work in Studio

Ask an agent in a thread to do something in Studio, such as "open logo.svg in VectorCraft and make the background transparent" or "trim the first five seconds off intro.mp4". The agent works in the Studio you have open next to that thread, and you can watch it as it goes.

Agents need a Hub window open to use Studio. If none is open, the agent will tell you.

## What each app can do today

| App         | Project files                      | Agent control                 |
| ----------- | ---------------------------------- | ----------------------------- |
| VectorCraft | Open and save                      | Yes                           |
| FilmCraft   | Open and save                      | Yes                           |
| FigCraft    | Open and save                      | Coming with the company build |
| SoundCraft  | Saves download through the browser | Yes                           |
| PhotoCraft  | Coming soon                        | Coming soon                   |

PhotoCraft works on its own today: open and save files with its own menus.

## Good to know

- **App preferences reset.** Settings you change inside an app, such as panel layout or recent colours, aren't kept between sessions.
- **Save before you leave.** Studio doesn't save for you, and an app reloaded in a new window starts empty.
