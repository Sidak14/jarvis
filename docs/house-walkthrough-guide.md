# How the 3D house walk-throughs were made

How two real houses became walkable websites, between 30 December 2026 and 2 January 2027: what was needed, every step in
order, how long each took, what it cost, and what went wrong. Use it to do another house, or to redo one of these.

- **House A, the new house:** two storeys, under construction, built from the builder's floor plan. At `/bypass/house`.
- **House B, the current house:** one storey, copied from sale photos and a small floorplan, furniture included. At the second public
  link in `src/app.ts`.
- **The finish:** house B's movable furniture placed in house A at real size, with an Old layout / New layout switch.

> **This repository is public and holds only the web page code and this guide.** The models, scripts, plans and photos are in `~/home3d`
> on the server and are not in git. Without that folder, this guide explains the method but the commands won't run. Back it up privately.
> Never commit the plans, site photos, addresses or GPU keys.

## 1. The short version

| | |
| --- | --- |
| **Time in the work sessions** | About 26 hours over 4 days, including detours, waiting for renders and questions |
| **GPU cost** | About US$10.20 in total (worked out from run time, as the billing page wasn't reachable) |
| **Other costs** | $0. Blender, the textures and the downloaded models were free |
| **A second house, once the tools existed** | About 5 hours and $0.46 (house B) |
| **Moving furniture between the houses** | About 2.5 hours and $0.97 |

The cheapest route, knowing what we know now:

1. Turn the floor plan into data, and check it over the plan.
2. Build the plain house. **Get the layout approved.**
3. Choose the light in plain grey, then add colour.
4. Furnish room by room, with worn, creased, real-looking things. **Get the look approved.**
5. Make a light web version, and rehearse the whole lighting job locally at low quality.
6. Rent one GPU for 20 to 40 minutes to calculate the light. Delete it.
7. Clean the light maps, pack, test in a browser, publish.
8. Rent once more for photos and 360° views, if wanted.

Skip the film unless you really want it. The two films took roughly $4 to $5 of the total.

## 2. What you need

### Computer

It was all built on a small server: Intel i5-7500T (4 cores), 7.6 GB memory, no usable graphics card, Ubuntu 24.04. It also runs Jarvis, so
every Blender job was capped. Allow 35 GB of disk. More memory would remove many of the workarounds below.

### Software

| Tool | Used for |
| --- | --- |
| Blender 5.3.1, run from Python scripts with no window | Modelling, rendering, calculating light |
| Python 3 with numpy and Pillow | Light-map clean-up, photo packing |
| Node 22, three.js 0.188 | The viewer |
| `gltf-transform` | Compressing the 3D model |
| `playwright-core` and Chrome | Browser tests |
| `ffmpeg` | The films |
| `rsync`, `ssh`, `curl` | Working with the rented GPU |

### Accounts and permissions

- **RunPod**, with prepaid credit (we used two lots of $10) and auto top-up off. It needs an SSH key made only for this, and an API key limited
  to Pods read/write with an expiry date. Keep the API key in `~/.config/runpod/key`, mode 600. Don't paste it into a chat.
- **Permission** from the builder and the owner: to use the plan, to process it on a rented computer, and to put it on a public page. These are
  three separate questions. The public one was still worth confirming with the owner when this was written.

### Information about the house

Get these **before** building. Most rework came from not having them.

- The floor plan with measurements. Read handwritten changes too: we missed several at first.
- Elevations and sections, for window heights, ceiling heights and the roof
- Which way north is (a phone compass at the back window is enough)
- Site photos. Ours corrected the front, the sun direction, the bathroom and the kitchen sink.
- For an existing house: 15 to 20 sharp photos, plus a few tape measurements, including ceiling height

### Free materials

- **[Poly Haven](https://polyhaven.com):** scanned textures, models and sky pictures, free for any use
- **Cleveland Museum of Art open access:** the paintings

## 3. Time and cost by stage

Times are from the session log, start to finish of each stretch of work.

| When | Stage | Time | GPU cost |
| --- | --- | --- | --- |
| 30 Dec | Install, read plan, 4 styles, first room, stills | 1 h 45 | $0 |
| 30 Dec | First walkable version (kitchen, dining, living), added to Jarvis | 1 h 25 | $0 |
| 30 Dec | Whole-house plan data and plain model | 0 h 30 | $0 |
| 30 Dec | Furnish 13 rooms, two-floor walking, 360° spots, film draft, corrections from site photos | 3 h 20 | $0 |
| 30 Dec | First GPU run: light, 12 360s, film 1 (73 s) | 2 h 25 | $1.95 |
| 31 Dec | "Looks like Blender" rework, all rooms, film 2 (37 s), 44 photos, 12 360s | 3 h 05 | about $5.75 |
| 31 Dec | Grey light study, four skies in colour, cloudy photos of every room | 3 h 05 | $0.34 |
| 31 Dec | Cloudy 360s and photo gallery | 0 h 25 | $0.38 |
| 31 Dec | Planning the lighter model, and VR | 0 h 25 | $0 |
| 31 Dec | Walk-through rebuilt with the new furniture and cloudy light | 2 h 15 | $0.34 |
| 31 Dec | Measure tool | 0 h 10 | $0 |
| 1 Jan | House B: cameras solved from photos, everything modelled, flat pictures | 0 h 50 | $0 |
| 1 Jan | House B: made realistic | 2 h 00 | $0 |
| 1 Jan | House B: garage, web version, light, published | 2 h 15 | $0.46 |
| 2 Jan | House B's furniture placed in house A, layout approved | 0 h 25 | $0 |
| 2 Jan | Extra furniture, light, photos, 360s, layout switch, published | 2 h 00 | $0.97 |
| | **Total** | **about 26 h** | **about $10.20** |

What single jobs take:

| Job | This server | One RTX 4090 |
| --- | --- | --- |
| Light for a whole house (4096 px maps) | Not practical at full quality, estimated 6 h or more | 20 to 25 min, $0.31 to $0.38 |
| Photo, 2000 to 2900 px | 11 to 13 min at only 1600 px | 30 to 45 s |
| 360° view, 6144 px | Drafts only, 77 s at 1024 px | 80 s to 4.5 min |
| 25 photos and 13 360s together | | 40 min, $0.59 |
| Film, 37 s at 60 pictures a second, 1440p | | About 3.5 GPU-hours, roughly $3 to $4 |
| Clean up the light maps | 6 min | |
| Export both models and pack the site | 2 to 3 min | |

**A GPU makes it faster, not better.** The same scene looks the same on either. What made it look real was the light, the materials and the
worn, uneven shapes.

## 4. Where everything is

| Path | What |
| --- | --- |
| `~/home3d/plan/` | House A's measurements (`house.json`), 360° spots, private plan and site photos |
| `~/home3d/scripts/` | House A's scripts, and the shared ones |
| `~/home3d/house2/scripts/` | House B's scripts |
| `~/home3d/web/f2/` | Scripts and data for the furnished version of house A |
| `~/home3d/gpu/` | GPU runner, job plans, logs, `fleet_cost` |
| `~/home3d/assets/` | Downloaded textures, models and skies |
| `~/home3d/web/public/` | **Live** house A. The old layout is in `before/` |
| `~/home3d/web/public_before_furn/` | House A before the furniture move. **Both viewer build scripts read from it, so don't delete it** |
| `~/home3d/house2/web/public/` | **Live** house B |
| `~/home3d/web/stagef/` | Test copy of the furnished version |
| `src/ui/house.ts` in this repo | Serves those folders, with and without login |

**Coordinates.** `x` runs across the plan, `Y` along it, in metres. Blender is `(x, -Y, z)` and the viewer is `(x, z, Y)`. House A has the street at
large `Y` and the first floor at 3.0 m. House B has the street at small `Y`.

## 5. Step by step

### Step 1: Set up safely

Blender unpacks into `~/home3d`, with nothing installed system-wide. Run every job with limits so it can't take Jarvis down, and **only one heavy
job at a time**:

```bash
systemd-run --user --quiet --wait --pipe --collect \
  -p MemoryMax=4400M -p MemorySwapMax=1500M -p CPUQuota=330% -p Nice=19 \
  ~/home3d/blender-5.3.1-linux-x64/blender -b --factory-startup --python-exit-code 1 -P SCRIPT.py -- ARGS
```

Two wrappers do this: `house2/run.sh /full/path/SCRIPT.py args`, and `house2/runb.sh FILE.blend SCRIPT.py args`. Only `runb.sh` passes settings
through, with `ENVS="A=1 B=2"`.

### Step 2: Turn the plan into data

1. Zoom into the plan and write every wall, opening, room and stair as numbers. House A: `scripts/plan_house.py` writes `plan/house.json`.
2. Draw that data back over the plan (`scripts/overlay.py`) and check it lines up.
3. Render a plain doll's-house view of each floor (`scripts/plain.py -- ground out.png`).
4. **Stop and get the layout approved.** Walls are slow to change after furnishing.

**With photos instead of a good plan (house B):** the floorplan was only 600 px wide, so it was scaled from seven printed room sizes. Then each
photo's camera position was solved from points whose place on the plan was known (`house2/scripts/camfit.py`). That lets you render from the same spot
as each photo, compare side by side, and read furniture positions off the photos. The best views fitted to within a few centimetres.

The main listing site blocked automated visits. We didn't try to get around that, and used sites that opened normally. Asking the owner for
photos is simpler.

### Step 3: Build and furnish

- **House A:** `scripts/whole.py` builds the shell and shared furniture, and `scripts/rooms/*.py` adds each room. `lived.py`, `objects.py`, `softbed.py` and
  `outside2.py` add the realistic layer.
- **House B:** `house2/scripts/build.py` runs `shell.py`, `furn.py`, `gar.py` and `site2.py` using the toolkit in `lib.py`, and saves `house2/out/house.blend`. Every
  piece of furniture is its own model and named group, which is what made moving it later easy.

Work one room at a time: small preview, list the three worst faults, fix, look again. Check that doors don't block each other and every room can be
reached on foot.

### Step 4: Make it look real

The first version looked like "something done in Blender", even after the GPU run. This is what fixed it:

| Looked fake | Fix |
| --- | --- |
| Flat blue sky, many ceiling lights on by day | One photographed sky, no hidden helper lights |
| Balloon cushions, smooth beds | Cloth simulation (`softsim.py`, `cloth.py`): creases, sagging, piped seams |
| Even leather, wood and stone | Scanned textures tinted to match, uneven shine, smudges, wear |
| Razor-sharp edges | Round edges by 1 to 3 mm |
| Empty surfaces | Books, cups, cables, switches, shoes, clothes |
| Round trees, plain hedge | Scanned plants of several kinds, neighbours' houses, a fence |
| Pink, blue or orange walls | White balance measured from the painted wall, room by room |

### Step 5: Choose the light in plain grey

1. Turn off every light except sun and sky, and make everything one grey (`scripts/clay.py`).
2. Work out the sun's real height and direction for the city and time (`sunpos.py`), then pick a sky whose sun is at that height. Measure it from the
   picture (`hdrsun.py`), because the labels were sometimes wrong by 20°.
3. Render the same view four times: cloudy, high sun, low sun, evening (`light.py`). Repeat in colour (`colour.py`).
4. Pick one. We chose **cloudy**, used everywhere since (`cloudy.py`).

Use the visible ceiling lights only where there is almost no daylight, such as the garage, pantry and wardrobes.

### Step 6: Move furniture between houses

Only for the furnished version of house A.

1. `web/f2/sets.json` lists each set of pieces with a rotation, `x`, `Y` and height. One person's furniture stays in one set.
2. `scripts/f2place.py` lifts the sets out of house B at exact size and puts them down in house A.
3. `f2plan.py` draws them on the plan, `f2walk.py` checks the gaps (at least 60 cm), and `f2prev.py` makes quick pictures. **Get the layout approved.**
4. `f2rules.py` says which old stand-in pieces go. `f2merge.py` joins everything, and its `ADD` list holds the extra rugs, lamps, bookcases and so on.

### Step 7: Make the light web version

A browser can't calculate realistic light live, so the light is worked out once and saved as pictures ("light maps") laid over every surface.

`web/f2/all.sh` runs steps 1 to 5:

1. **Merge** the house and furniture.
2. **Slim and simplify** (`web1f.py`): house A went from about 26 million triangles to under 2 million. Clothes survive at 1 to 4% detail. Wicker does
   not, so keep it nearly whole.
3. **Group:** `shell` (walls and floors), `furn` (big furniture), `vtx` (small or soft things, lit per point), `yard`, `garden`, `glass`, `mirror`.
4. **Turn faces the right way** (`web2f.py fix`, `seenf.py`). Anything facing away from the room is lit from the wrong side and comes out black.
5. **Lay out the light maps** (`web2f.py uv`) and **measure each room's brightness** (`web2f.py meter`).

Then run `web/f2/rough.sh`, which does the whole job at low quality for free. **Don't rent anything until the rough version looks right.**

### Step 8: Calculate the light on a rented GPU

One RTX 4090 on RunPod Secure Cloud was $0.89 an hour. `gpu/fleet_b.py` handles the whole thing from a plan file:

```bash
cd ~/home3d
# the upload must not contain your account name or other private words
python3 web/f2/scrub.py web/build/f/stage.blend web/build/fup/stage.blend   # prints any private words it still finds: must be {}
systemd-run --user --unit=fleetF bash -c "cd ~/home3d; python3 gpu/fleet_b.py gpu/plan_f.json > gpu/fleet_f.out 2>&1"
tail -f gpu/fleet3.log
```

A plan file lists the GPU type, the time limit in minutes, the **exact files** to upload, the commands and the results folder. Copy `gpu/plan_f.json`
(light, 70 min limit) or `gpu/plan_s.json` (photos and 360s, 60 min limit).

The runner rents, uploads, installs Blender, runs, copies results home every 20 seconds and deletes the GPU. Four things stop it costing money by
accident:

1. It is deleted as soon as the results are home.
2. It is deleted after about 5 idle minutes.
3. RunPod's own stop time is set when it is created.
4. A separate timer on this server deletes it at the limit.

Always finish by checking that nothing is rented. This should return an empty `pods` list:

```bash
curl -sS -K ~/.config/runpod/curlrc https://api.runpod.io/v2/pods
```

Light settings: 4096 px maps and 512 to 2,048 samples, with adaptive sampling **off**, followed by gap filling and noise removal.

### Step 9: Clean, pack and test

```bash
bash web/f2/fin.sh                 # fix the crinkled joins, export both models, pack into web/stagef
bash web/f2/clean.sh               # fix thin dark lines; results go to web/build/ffix
cp web/build/ffix/lm_{shell0,shell1,furn0a,furn0b,furn1a,furn1b}.npy web/build/fout/
bash web/f2/fin.sh again           # export and pack again with the clean maps
python3 scripts/fixview.py web/stagef
```

`fin.sh` rebuilds the viewer and empties the photo and 360 lists, so run `fixview.py` and the packing in step 10 **after** it, every time.

To see it, run `SITE=stagef PORT=8096 node web/server.mjs`. Then test, one browser at a time, after loading `scripts/webtest.env`:

| Test | Checks |
| --- | --- |
| `node web/f2/testf.cjs OUT URL "Living,Garage" walk` | Loads, no errors, 40,000 random steps never enter a wall |
| `bash web/f2/multi.sh "" "name:x,z,lookx,lookz,floor;…" out.jpg` | Pictures from any spots, on one sheet |
| `node web/f2/ui.cjs OUT URL` | Layout switch both ways, photos, phone size |
| `node web/f2/pano.cjs OUT URL` | Opens a 360° view |

**Look at every room, hall and wardrobe.** Our worst fault was in the hallway, which the first ten test pictures didn't include.

### Step 10: Photos and 360° views

1. Check the cameras locally at tiny size (`scripts/cloudf.py`, with `LOWMEM=1`).
2. Render on the GPU with `gpu/plan_s.json`.
3. Set brightness and white balance with `scripts/grade2.py`. This needs no re-render, so adjust freely.
4. Pack them:

```bash
P=~/homeassistant/venv/bin/python3
SPOTS=web/f2/spots.json $P scripts/panoweb.py renders/f2 web/stagef
$P scripts/photowebf.py web/stagef web/public_before_furn
```

### Step 11: Publish

1. Back up the live folder.
2. Put the old version in `before/` inside the new one. Add the switch to both with `scripts/switchf.py`, and run `fixview.py` on both.
3. Remake the `.gz` files. **An old `.gz` is served instead of the new file**, so never leave one behind.
4. Search the files for names, addresses and account names.
5. Copy to a new folder and swap it with `web/public` by renaming, so visitors never see a half-copied site.
6. Test the public address, and check that other Jarvis pages still ask for a login.

New files need no Jarvis restart. Changes to `src/ui/house.ts` do.

## 6. What the viewer does

- Walking with keys, mouse, touch stick or by clicking the floor, with walls and furniture solid
- A lighter model for phones and headsets, and automatic sharpness on slow devices. Add `?stats` to the address to see the speed.
- Brightness and white balance that change from room to room, like a camera
- Mirrors and shiny surfaces that reflect their own room
- 360° spots, a photo gallery, a measure tool, VR, and the layout switch

Measured sizes matched house A's plan to within about 2 cm. Phone size and VR were tested in simulators only, not on a real phone or headset.

## 7. What went wrong, and how to avoid it

**Looks**

| Problem | Cause | Fix |
| --- | --- | --- |
| No daylight in the rooms | Window glass treated as solid | Make glass see-through when calculating light |
| Black walls, roofs, headboards | Faces pointing the wrong way | Turn them before the GPU run, and check with rays from inside the rooms |
| Blotches in dark areas | Adaptive sampling stopped too early | Turn it off |
| Peeling-paint patches in the hall | Clean-up limits copied from the other, brighter house | Set the limits per house: `web/f2/clean_f.py` and `hide_f.py` |
| Black speckled tree | Leaf pictures had lost their see-through background | Rebuild the cut-out from the black surround |
| Black bathroom mirror | It reflected the wardrobe behind the wall | Use the room the mirror itself is in |
| Washed-out garden | No brightness setting for outdoors | Add outdoor zones (`fixview.py`) |
| Garage and pantry too yellow or pink | White balance under lamps | Regrade, no new render needed |

**Process**

| Problem | Fix |
| --- | --- |
| Server ran out of memory | One heavy job or one browser at a time. Split big jobs. |
| First GPU run died, one file missing ($0.03) | Rehearse locally with exactly the files being uploaded |
| Upload held the account name | Run `scrub.py` on every `.blend` first |
| Downloads from the GPU were cut off | Run long jobs detached, and copy results as they appear |
| Two GPUs in one data centre couldn't reach each other | Upload from home instead. New accounts were also limited to 8 GPUs at once. |
| A wait loop stopped early | It searched for "rror" and matched "mirror". Wait for an exact finished word. |
| Live Jarvis files were overwritten | `npm run build` and `npm test` write into the live `dist`. To check only, run `npx tsc --noEmit`, or build elsewhere with `--outDir`. |
| House B's viewer script broke after house A changed | `webapp2.py` now reads `web/public_before_furn` |

## 8. Doing another house

Plan on about 5 hours and under $1.50 for a single-storey house with photos and 360s, based on house B and the last photo run. A two-storey house with no photos
of the furniture will take longer. The scripts have house-specific numbers in them, so copy house B's folder and replace `shell.py`, `furn.py` and the camera
points, rather than running them as they are.

- [ ] Permissions, plan, photos, north and ceiling height collected
- [ ] Plan data drawn over the plan and matching
- [ ] **Owner approves the layout**
- [ ] Light chosen
- [ ] Rooms furnished, every room looked at
- [ ] **Owner approves the look**
- [ ] Rough web version walks and looks right, for free
- [ ] Upload checked for private words
- [ ] **Owner approves the GPU cost**
- [ ] Light calculated, GPU list empty
- [ ] Every room, hall and wardrobe checked in the browser
- [ ] Photos and 360s packed, GPU list empty
- [ ] Old version backed up, new one live, public address tested

### Prompts that worked well

- "Do one room at a time, and after each room estimate how much longer it'll take."
- "Test it all locally, then get the GPU for the polished finish."
- "Turn off every light except the sun and the sky. Show me the room in plain grey first."
- "Show me the same room four times: a cloudy day, a high sun, a low sun, and evening with lamps. I pick one."
- "Keep a maximum of 3 hours, delete it if it sits idle for 5 minutes, and keep a hard time limit as a backup."

## 9. Still not perfect

- **House A guesses:** north (the back faces roughly west-north-west, give or take 15°), the reworked bathroom, the garage door, the feature wall and the
  main bedroom's door swing
- **House B guesses:** the 2.65 m ceiling, and what is inside rooms with no photos. The furniture is from sale photos, so it may have changed.
- **House A's garage:** the poker table blocks the way to the front, and no car fits with everything in it.
- **Small flaws:** faint lines where some wall panels meet, and simplified shine on metal and glass
