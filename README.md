# Glass Brush

A browser drawing tool where every stroke becomes a material: glass that bends
the backdrop, chrome, gold, glaze, clay, stone, pearls, thorny vines, sand and
paper emboss. It is plain HTML, CSS and JavaScript, with no dependencies and no
build step.

## Run it

```bash
python3 -m http.server 8000
```

Then open <http://localhost:8000>. Opening `index.html` straight from disk also works.

## Using it

- **Draw** with a mouse, a finger or a pen. Slow strokes come out thicker, and pen pressure
  changes the width. When a pen is in use, touches are ignored, so you can rest your palm on the
  screen. Hold **Shift** for a straight line. **Space** picks a random brush.
- **18 materials:** Glass, Chrome, Gold, Black Iron, Carved Steel, Ribbed Metal, Glaze, Clay,
  Chip Plastic, Stone, Foam, Porous, Pearls, Thorn Vine, Leafy Vine, Sand, Stipple and Paper
  Emboss. Each has five preset colours. Press **+** to keep your own colours; they are saved in
  this browser.
- **Modes:**
  - **Fuse** melts strokes into one mass.
  - **Stack** lays each stroke on top of the ones below, with cast shadows.
  - **Plate** lays down a flat, opaque slab.
  - **Press** pushes a dent into what is already drawn.
  - **Erase** cuts through everything.
- **Shape:** size, relief, convexity (flat to pointed), grain, chaos (the line wanders and
  swells), edge roughness and dents (a hammered surface).
- **Ends:** each end of a stroke can be round, sharp or bulb, with an adjustable taper length.
- **Surface pattern:** displace the surface with waves, ripples, cells, knurl, weave, noise or
  your own image (light areas rise, dark areas sink), with depth and scale.
- **Symmetry:** mirror left–right and/or top–bottom, repeat 2–32 times around the centre, and
  move the centre with **Set centre**. Dashed guides show the axes.
- **Layers:** every stroke is a layer. Select one to change any of its settings, or drag it on
  the canvas to move it. Hide, reorder and delete layers. Everything can be undone.
- **My brushes:** save the current settings as a brush with its own preview tile, then load it
  with one click. Brushes are saved in this browser.
- **Light:** direction, height and edge glow relight the whole picture.
- **Your artwork as the background:** press **Load artwork**, drop an image onto the canvas, or
  paste one. An empty canvas takes the artwork's shape right away; later, **Match canvas shape**
  does it and keeps your drawing in place. Show the artwork filling the canvas, whole, framed,
  or as a faint sketch to trace (left out of exports). Set its size and opacity, and drag it into
  place with **Move artwork**. Glass refracts it. Without artwork, use a plain colour, dot grid or
  stripes, in any colour.
- **Export:**
  - **Drawing only** gives you your strokes on a transparent background. Glass becomes truly
    see-through, so you can place it over anything.
  - **Selected layer only** gives you just that layer, transparent.
  - **Drawing on its background** gives you the whole composition.
  - Format is PNG or JPG. Size is screen size, 2×, 3× or **Artwork's full resolution**, which
    puts your artwork at its own pixel size. All sizes are capped by available memory.
- **Zoom:** pinch with two fingers, or Ctrl/⌘ + scroll; scroll pans; **Fit** resets.
  **Full screen** (`F`) hides the browser.
- Keys: `Ctrl/⌘+Z` undo, `Ctrl/⌘+Shift+Z` redo, `E` eraser, `X`/`Y` mirror, `F` full screen,
  `Space` random brush, `[` `]` size, `+`/`-` zoom, `0` fit, `Esc` stop editing a layer.

## How it works

`js/engine.js` holds the renderer, and `js/app.js` holds the UI, input, history and export.

1. **Strokes are data.** Each stroke stores its points `{x, y, radius, slowness}`
   and its style. Nothing is baked in, so undo, restyle and relight just re-render.
2. **Path smoothing.** Pointer samples are joined by quadratic curves through their
   midpoints, so fast strokes don't show creases.
3. **Height field.** Along the path, the engine stamps discs into a per-pixel height
   buffer using a profile: a round tube (`√(1−t²)`), a flat slab for stone, or a soft
   mound for emboss. With stacking off, heights are max-merged and strokes fuse into one form.
   A coverage buffer keeps edges anti-aliased, and an owner buffer records which
   stroke is on top. A stacking stroke reads the height of the layers below it and
   rests on them. The lift is sampled in rings around each stamp and smoothed along
   the path, so the stroke climbs over what it crosses instead of jumping up.
   Pearls place spheres at even spacing. Thorn Vine and Leafy Vine add tapered spikes
   or leaves on alternating sides. Sand and Foam scatter seeded random grains and
   bubbles. Porous carves spherical hollows a little behind the pen.
4. **Shading.** The surface normal comes from the height gradient. A short ray toward
   the light finds taller layers in the way, which gives cast shadows. Then:
   - Glaze, clay, stone and sand use diffuse light plus a specular highlight, with
     noise grain mixed into the height.
   - Metals reflect the view ray into a simple studio: dark floor, sky with a horizon line,
     a key softbox, a long strip softbox and bounce light.
   - Grain, dents and surface patterns are height maps added on top of the form before
     the normal is taken, so they catch the light like real relief.
   - Glass bends the background along the surface normal (refraction), with each colour
     channel bent slightly differently (dispersion). It absorbs more colour where it is
     thicker, reflects the studio more at grazing angles (Fresnel), and darkens in a band
     at the rim. It also gets two highlights and a caustic on the side away from the light.
     When exported without a background, it is rendered with real transparency instead.
   - Stipple turns the lighting into ink dots on a jittered grid, with bigger dots where
     the surface is darker.
5. **Shadow.** A CSS `drop-shadow` on the stroke canvas follows the light direction.
   The same filter is applied when exporting.
6. **Speed.** While you draw, only the changed rectangle is re-shaded. A full rebuild
   of a typical canvas takes about 60 ms. Random brushes use a seeded RNG, so a rebuild
   matches the live drawing pixel for pixel.

To add a material, add an entry to `MATERIALS` in `js/engine.js`. Give it a `shade`
model (`phong`, `metal`, `glass`, `pearl`, `chips` or `stipple`), a `profile`, and optionally a `stamp`
type. It shows up in the picker with a rendered preview automatically.

## Wave Stamp

A second tool, in `stamp/`: open `stamp/index.html`, or follow the **Wave Stamp ↗** link in Glass Brush.

You paint with gradient stamps over a background that moves in waves. It is made for Instagram
posts and stories.

- **Brushes:** halo square, ringed orb, colour bars and checkerboard. Each stroke is a row of
  stamps placed every *spacing* pixels. The colours shift a little with each stamp (*gradient
  speed*), so the overlapping edges form striped ribbons. *Bands* sets how many times the
  palette repeats inside one stamp.
- **Colours:** three colours, edited by hand or with **Randomize**.
- **Erasers:** a square, an ellipse, or a letter you type.
- **Symmetry:** off, left/right, top/bottom or both, with optional guides.
- **Background:** dots, squares or your own letters, in any two colours. Set the size and
  spacing, and the wave speed and intensity. **Pause** freezes it.
- **Glass:** ribbed glass over the whole picture. Each rib squeezes and flips the strip behind
  it like a cylinder lens.
- **Formats:**
  - Post (4:5, 1080 × 1350)
  - Story (9:16, 1080 × 1920)
  - Square (1080 × 1080)
  - Wide (1920 × 1080)

  Overlays show Instagram's safe zones or a thirds grid; they are never exported.
- **Export:** a PNG at the format's full size, or **Record loop video**. The video records
  exactly one wave cycle (π ÷ wave speed seconds), so it loops without a jump. It is MP4 where
  the browser can encode it, otherwise WebM.
