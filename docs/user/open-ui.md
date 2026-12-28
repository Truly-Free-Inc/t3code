# Open UI design reference (Labs)

Open UI is a library of more than 2,400 recorded interactions from real apps: gestures, transitions and motion, each with a guide that says what happens and what to check when you build it. With it on, agents that design or build UI can look up how real apps do a bottom sheet, a swipeable carousel or a pull to refresh, instead of designing from habit.

## Turn it on

It is off by default. Turn on **Settings → Labs → Open UI design reference** on the server where your agents run. Turn it off to hide the tools again.

## What agents get

Agents can find the closest examples for a task, search by tag, app or pattern, read a guide, and get links to the recording and screenshot. You see each lookup in the thread like any other tool call. Recordings open on GitHub, in your browser.

## Where the data comes from

The catalog is not part of The Hub. The server downloads it from the public [21ar/open-ui](https://github.com/21ar/open-ui) repository the first time an agent needs it (about 20 MB) and keeps a local copy, so later lookups are fast and nothing downloads when the server starts. Ask an agent to refresh the catalog when you want newer entries.
