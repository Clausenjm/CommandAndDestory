# Sprites

> **Units, player buildings, resources (names, icons, crystal fields) and enemy bases don't need this file.** Use the **Dev** button in the game's top bar:
> add or delete units for either side, set their stats and portrait, upload a sprite sheet and cut it
> into idle / move / attack / death animations (grid, manual boxes, or auto-detect), and draw
> hand-made Axiom bases, and edit or add player buildings (per-faction icons and sprites) on the Buildings tab.
> While `npm run dev` is running, **Save** writes `public/data/units.json`, `public/data/buildings.json`, `public/data/resources.json`,
> `public/data/bases.json` and uploaded pictures in `public/assets/custom/`. On a built copy of the game
> Save downloads the JSON files instead; copy them into `public/data/`.
>
> **Units with separate parts** (a tank turret on its hull, a gun on a buggy): under the unit's battle sprite, use
> **Extra parts**. Each part has its own picture or frames (it can come from the body's sheet), is dragged into place on
> the body and gets a turning point. The usual choice is **Animation for each direction**: on the direction compass
> (↖ ↑ ↗ ← → ↙ ↓ ↘) give each direction the frames that turn the part there (the last one is held while shooting, and it
> plays backwards to turn back), plus optional "shoot" frames. A target in the next column uses the diagonal on that
> side; a target straight ahead keeps the resting pose unless ↑ (or ↓ for defenders) has frames. Parts can also stay
> still, rotate one picture, or pick from a full circle of angle frames. A unit can have several parts.
> The body's own sheet can have "shoot" frames per direction too (the compass in its Cut frames window); they replace
> the plain attack when shooting that way, which suits enemy soldiers firing ↙ / ↘.
>
> **Frames that jump around:** in Cut frames, open **Line up**. Each frame is drawn over a faded copy of the resting
> frame; drag it (or use the arrow keys) until the parts that shouldn't move sit on top, or press **Auto line up all**.
> For turrets, choose **a turning part**: put the yellow turning point on the turret ring (Set turning point / Find
> middle), then **Every direction**. It works out how far each frame is turned and keeps the turning point in place.
> The nudges are saved with the sheet (`offsets`) and used in battle. Auto-detect now cuts evenly spaced sheets as an
> exact grid.
>
> **Defence buildings** (turrets, walls, bunkers) live in `public/data/defences.json`, edited on the Dev page's **Defences**
> tab exactly like units (stats, sprite, extra parts such as a turret on its base). They can only go in a defence grid:
> the player's **Defence** tab (4 rows in front of the base) or the battlefield half of an enemy base. Damage 0 = a wall.
> Player units can be set to "Placed in: Attack waves / Defence grid / Both".
>
> **How units meet each other** (unit editor): **This is** gives a unit kinds (tags) like infantry, vehicle, wall.
> **Blocked by** = it stops in front of those and has to destroy them. **Drives over** = it rolls over those without
> stopping and damages each once. **Shoots first** = it stops to kill those first, even in the next column. Lists take
> tags or single units. **Sight** = how many tiles of fog it uncovers.
> **Strong against / Weak against** = kinds or single units it deals more (×1.5) or less (×0.8) damage to; a single unit beats a kind.
> **Combat tab:** the damage formula for every shot (D damage stat, H health 1–100, X shooter level, Y target level,
> S strong/weak, W supply weight), plus the strong / weak values. Saved in public/data/combat.json.
> **Shot reveal** = tiles of fog it uncovers around whatever it shoots (0 = just that tile).
> Squads that run out of ammo (and have nothing to drive over) wait where they are and a dropship flies them out.
>
> **Upgrade costs** (Buildings tab): cost × growth sets the curve; **+ Custom level** fixes one level by hand and
> **+ Formula for a level range** changes a range, e.g. `+100`, `-10%`, `*1.5`, `L * 300`, `prev + 150`,
> `base * 1.1 ^ n`, `if(L >= 10, base * 2, base)`, `0` (remove). A later rule wins. Press "Formula help" for the list.
>
> **Enemy bases:** set **Columns (lanes)** (3–30). Narrower than 9: your formation's middle columns attack down them.
> Wider than 9: the designer grid and the battle scroll sideways, and the player picks which 9 columns to attack on the
> attack setup screen (◀ ▶ / slider). Paint **fog of
> war**. Fog only covers the battlefield (set `BASE_FOG` in battle.ts to allow it over the base): foggy squares are shaded (the map still shows, like StarCraft II) and enemies in them show as red targets until your troops come within their sight or shoot at them; what they uncover stays visible.
> Destroying every **Axiom Command Center** in a base wins the battle and destroys everything else in it (`HQ_KIND` in battle.ts).
>
> **Unit levels** (unit editor → Upgrades): max level, strength per level, level-2 cost × growth, plus custom levels
> and formulas like buildings. **Buildings needed to upgrade**: any number of rows "building at level X for unit levels
> from–to"; X can be a formula (`L`, `L + 2`, `ceil(L / 2)`). Every placed squad / defence piece has its own level: it starts at 1 and the player clicks it in the
> Army / Defence grid (or attack setup) to upgrade just that one.
>
> **Range:** a unit shoots up to its range in tiles, and into as many columns to each side as its range rounded down
> (at least 1): 2.5 → 2 columns, 3 → 3. **Stats per level** (Upgrades) changes range, armor, ammo, etc. per level or
> level range with numbers or formulas (`+0.5`, `start + 0.5 * (L - 1)`, `if(L >= 5, 3, base)`).
> Buildings have the same **Stats per level** (building editor): health, production per minute, crystal / power
> storage and supply. Without a rule a stat stays at its level-1 value; growth is a formula rule such as
> `start * 1.3 ^ (L - 1)` (+30% a level). The old "× per level" (levelBoost) is turned into that rule when loaded.
>
> **Portraits:** "Make from sprite…" lets you pick any frame of the body's sheet, include the extra parts (resting or
> aiming a direction), zoom and drag to frame it, and saves the picture as the portrait.
>
> This manifest is still used for Axiom camp buildings, the harvester drone and world-map icons.

Anything listed in `manifest.json` is drawn as an (animated) sprite.
Anything **not** listed keeps its built-in vector shape, so you can add art one piece at a time.

Edit `manifest.json`, then reload the page. Problems (a missing file, an unknown sheet) show up as
`[sprites]` warnings in the browser console, and that piece falls back to its shape.

## 1. Add a sheet

Put the image in this folder (or a subfolder) and list it under `"sheets"`:

```jsonc
// A grid of equal-sized frames, numbered 0,1,2... left-to-right, top-to-bottom
{ "key": "my-tank", "type": "spritesheet", "image": "units/tank.png", "frameWidth": 96, "frameHeight": 96 }

// A packed atlas (TexturePacker / Free Texture Packer: export as "Phaser 3" JSON Hash)
{ "key": "buildings", "type": "atlas", "image": "buildings.png", "data": "buildings.json" }

// A single still image
{ "key": "hub-still", "type": "image", "image": "hub.png" }
```

## 2. Point a game object at it

Under `"art"`, use one of these keys:

| What | Keys |
|---|---|
| Base buildings | `building-hub`, `building-extractor`, `building-generator`, `building-refinery`, `building-vault`, `building-battery`, `building-barracks`, `building-vehiclebay` |
| Faction versions | add `@<artSet>` to a key, e.g. `building-hub@paragon`. A faction's `artSet` is set in `src/game/data.ts` (Aegis uses `paragon`). Falls back to the plain key. |
| Crystal fields | `field-verdite`, `field-azurite` |
| Units (battle) | whatever `art` says in `src/game/units.ts`: `unit-rifleman` (Paragon), `unit-axiomRifleman` (Axiom) |
| Axiom camp buildings | `axiom-command`, `axiom-storage`, `axiom-energy`, `axiom-reactor`, `axiom-processing`, `axiom-extractor`, `axiom-infantry` |
| Base harvester droid (drives around each Extractor) | `drone-harvester` |
| World map | `world-home`, `world-camp` (all camps), or per tier `world-outpost`, `world-fortress` |

Units are drawn as squads of soldiers. Animations used in battle: `idle`, `move` (walking), `attack`
(plays as they fire) and `death` (plays once; the body stays a few seconds, then fades).

### Combining animation strips into one sheet

`tools/combine_strips.py` takes several horizontal strips (one animation each) and stacks them into a
single sheet, lined up on the character's feet. This is how the rifleman sheets were made:

```
python tools/combine_strips.py client/public/assets/sprites/units/AXIOM/RiflemanAxiom.png --cell 128 --box 640 ^
    idle=client/public/assets/sprites/units/AXIOM/RiflemanIdleFrontAnimation.png:5 ^
    shoot=client/public/assets/sprites/units/AXIOM/RiflemanShootingFrontAnimation.png:5 ^
    death=client/public/assets/sprites/units/AXIOM/RiflemanDyingFrontAnimation.png:5
```

It prints the frame numbers for each row to paste into `manifest.json`.

```jsonc
"unit-breaker": {
  "sheet": "my-tank",
  "rotate": true,          // turn toward movement/target (draw the art FACING UP)
  "scale": 0.9,            // 1 = fills one tile
  "offsetY": -0.1,         // shift up/down by a fraction of a tile (tall buildings)
  "origin": [0.5, 0.5],
  "anims": {
    "idle":   { "frames": [0, 1], "frameRate": 4 },
    "move":   { "frames": [2, 3, 4, 5], "frameRate": 12 },
    "attack": { "frames": [6, 7, 8], "frameRate": 14 },     // plays once each time it fires
    "death":  { "frames": [9, 10, 11, 12], "frameRate": 12 } // plays once, then the sprite hides
  }
}
```

### Pre-rendered directions (instead of `rotate`)

For art rendered from 8 angles, list the frames in `"directions"`: the first faces the camera (down),
then each next one is turned counter-clockwise (down-right, right, up-right, up, up-left, left, down-left).
The game shows whichever frame matches the way the object is heading.

```jsonc
"drone-harvester": { "sheet": "harvester", "frame": 0, "directions": [0, 1, 2, 3, 4, 5, 6, 7] }
```

To turn a folder of renders into one sheet (same crop for every frame, so nothing jitters):
`python tools/pack_frames.py SpriteSheets client/public/assets/sprites/units/harvester.png --match "000*.png" --size 256 --cols 4 --brighten 1.35`
(run from the project root; frames are taken in filename order, `--match` picks which files).

For atlases, name frames instead of numbering them:
`"idle": { "prefix": "hub_idle_", "start": 0, "end": 7, "zeroPad": 2, "frameRate": 10 }`
matches `hub_idle_00` … `hub_idle_07`. Or list names: `"frames": ["hub_a", "hub_b"]`.

Without an `idle` animation, add `"frame": 0` (or a frame name) to show one still frame.

Animation names the game uses: buildings, fields and world icons play `idle`. Units play
`idle`, `move`, `attack` and `death`. Each one is optional.

## Art tips

- Top-down or 3/4 view, **units facing up**. Enemy units get flipped automatically unless `rotate` is on.
- Square frames work best (64, 96, 128 or 256 px). They're scaled to fit the tile.
- Transparent PNG background.
- The pre-rendered 3D look: model in Blender, put an orthographic camera at a fixed angle,
  render each animation frame, then pack the frames with Free Texture Packer.

`examples/` holds two generated demo sheets (Generator and Rover). Delete their entries
from `manifest.json` to go back to the shapes.
