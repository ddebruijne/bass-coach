# Bass Coach

Play along with a Guitar Pro tab on bass and get feedback on every note. The
app plays the song, listens to your bass through the audio interface, and marks
each note on the tab: on time, early, late, wrong note or missed. After each run
it summarizes what went wrong and suggests what to practice next.

It runs in the browser. Tabs render and play with the open-source
[alphaTab](https://www.alphatab.net/) engine, so it opens `.gp`, `.gp3`–`.gp7`,
`.gpx` and MusicXML files.

## Run it

```bash
npm install
npm run dev
```

Open <http://localhost:5173> in Chrome. Safari and Firefox may work but haven't
been tested.

### Your MyTabs library

The **Library** button lists the tabs in
`/Volumes/DockerContainerData/itsmytabs/tabs` (one folder per tab with
`config.json` and `tab.gp`). Point it somewhere else with:

```bash
BASS_COACH_LIBRARY=/path/to/tabs npm run dev
```

You can also use **Open…** or drop a file on the page.

## Run it on a server (Docker)

The image builds the app, runs the tests, and serves the result with a small
Node server (no other dependencies) on port 8080 inside the container. The
MyTabs `tabs` folder is mounted read-only at `/library`.

Every push to `main` publishes a multi-arch (amd64 + arm64) image to GHCR:
`ghcr.io/ddebruijne/bass-coach:latest`. Tags also get `:sha-<commit>`, and
pushing a `v*` tag adds `:<version>`.

1. Copy `compose.yaml` to the server. No source checkout or `.env` is needed.
2. Edit the `source:` path in the `volumes:` section to the itsmytabs `tabs`
   folder on the server.
3. `docker compose up -d`
4. In Pangolin, add an HTTP resource that points at the server on port 8723 (or
   at `bass-coach:8080` if you put the container on Newt's Docker network; see
   the comment in `compose.yaml`).

`docker compose pull && docker compose up -d` picks up a newer image later.

The GHCR package is private by default. Either make it public in the package
settings, or log in on the server once:

```bash
echo "$GHCR_TOKEN" | docker login ghcr.io -u <github-user> --password-stdin
```

`GHCR_TOKEN` needs only the `read:packages` scope.

To build from a checkout instead, replace the `image:` line in `compose.yaml`
with `build: .` and run `docker compose up -d --build`.

The browser only allows microphone access over HTTPS (or on localhost), so open
it through the Pangolin URL, not `http://<server-ip>:8723`. Pangolin's login in
front of it is fine.

`docker logs bass-coach` shows how many tabs the server found. If it reports
folders it couldn't read, set `user:` in `compose.yaml` to the uid:gid that owns
the itsmytabs files (`stat -c '%u:%g' <folder>`) and recreate the container.

## Setup with a Scarlett Solo

1. Plug the bass into the instrument input (input 2) and press **INST**.
2. Set the gain so the input meter peaks around -12 dB while you play hard. It
   must never show CLIP.
3. Turn on **Direct Monitor** so you hear your bass without delay.
4. Click **Start listening**. The app picks the Scarlett automatically. With the
   channel on `auto` it follows whichever input is louder; pick `input 2` if the
   mic input is picking up noise.
5. Run **Calibrate latency** once (under *Detection and latency*). Pluck the open
   A string on every click for 8 bars. This measures the audio delay the browser
   doesn't report, so timing feedback is accurate. Run it again if you change
   interface, buffer size or headphones/speakers.

The tuner under the meter shows the note you're playing and how many cents off
it is. Tune to the tab's tuning first (shown in the track picker).

## Practice

- **Bass in mix**: `off` mutes the original bass part so you play it, `quiet`
  keeps it as a guide.
- **Count-in** and **Click** add a bar of clicks before playback and a
  metronome during it.
- Drag over bars in the tab to select them, then **Loop**. **L** toggles the
  loop, **Space** plays or pauses.
- The speed slider runs from 25% to 150%.

Markers on the tab:

| Marker | Meaning |
|---|---|
| green | right note, within the perfect window (±30 ms on *normal*) |
| lime | right note, within the good window (±60 ms) |
| amber | right note, but early or late |
| red, with a label | wrong note; the label is what you played |
| dashed grey | missed |

The small tick under each marker shows where your attack landed: left of
center is early, right is late.

**Now** shows the running hit rate, on-time rate, streak and the timing of
your last 30 notes. **Last run** appears when a run or loop pass ends: hit
rate, average offset (negative = ahead of the beat), timing spread, and tips.
The tips point out rushing or dragging, subdivisions you place differently
(for example offbeat 8ths landing late), your most common wrong note, and the
bars with the most trouble. A button loops that spot.

**Speed trainer**: turn it on, loop a few bars and start slow. After each clean
loop pass (90% hit by default) it raises the speed one step, up to the limit
you set. Under 60% it steps back down. The first pass after you press Play is a
warm-up and doesn't count.

**History** keeps your recent runs per song and track (stored in the browser).

**Strictness** (under *Detection and latency*) sets the perfect/good windows:
relaxed ±40/80 ms, normal ±30/60 ms, strict ±20/40 ms.

## What gets judged

- Every note attack on the selected track, with repeats played out. Tied notes
  aren't new attacks and are skipped.
- Hammer-ons, pull-offs and legato slides are expected without a new attack.
- Dead notes and harmonics are judged on timing only.
- Ghost notes and grace notes count when you play them and are skipped silently
  when you don't.
- A note one octave off counts as right. Bass pitch detection occasionally
  slips an octave, and fretting the same note an octave away is rare.
- With double stops, any of the notes counts.

## How it works

`src/audio/dsp/detector.ts` runs in an AudioWorklet on the input. It finds
attacks three ways: a rise in the low-frequency envelope (a pluck after a damp),
a pick or finger transient above 1.5 kHz, and a break in the waveform's
cycle-to-cycle repetition (a re-pluck of a ringing string, or a new note without
a level jump). Pitch comes from YIN on a ~8 kHz copy of the signal, down to the
low B string. A note is reported once its pitch settles, usually 50–100 ms
after the attack, stamped with the attack time.

`src/coach/clock.ts` maps alphaTab's playback position to the browser clock.
`src/coach/matcher.ts` pairs each played note with the closest expected one
within a window that scales with the tempo, and splits loops into passes.
`src/coach/summary.ts` builds the run summary and tips.

## Tests

```bash
npm test          # detector on synthetic bass audio, note extraction, matcher and tips
npm run typecheck
npm run build
```

The note-extraction test also opens the sample tab
`/Volumes/DockerContainerData/itsmytabs/tabs/21/tab.gp` when that file exists.

## Limits

- Playback uses alphaTab's built-in synth. The original recordings in your
  MyTabs library aren't used yet.
- Detection is tuned on synthetic bass signals and a browser run with recorded
  input. Real basses vary: if soft notes are missed, raise **Sensitivity**; if
  string noise creates extra notes, lower it or raise the **Noise gate**.
- Slap and heavily muted or distorted tones may give less reliable pitch.
