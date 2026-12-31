# `src-cmajor.library` — Definitive Fastest Cmajor DSP & Fast-Math Library

> **Mandatory Reference for All Coding/DSP Agents (Gemini, GPT/Codex, Claude) & Human Contributors**
>
> This tree is the **single source of truth** for high-performance, zero-transcendental-in-hot-path Cmajor 1.0 DSP primitives in `libcmajor`. Every module here is **standalone-compilable**, **verified under `cmaj.exe` at both `-O3` and `-O4` (`/fp:fast`)**, and numerically benchmarked by [`tests/verify-library.cjs`](tests/verify-library.cjs).

---

## 1. Golden Performance Rules (Read Before Writing Any `.cmajor` File)

1. **Zero transcendentals inside audio-rate `loop {}`:**
   Never call `pow`, `exp`, `sin`, `cos`, `tan`, `tanh`, `log`, `log10`, or `sqrt` per sample inside `loop {}` (or inside helper functions called from `loop {}`).
   - Precompute static coefficients in `init()` and parameter-driven coefficients in `event` handlers.
   - When audio-rate modulation requires trig, pitch, dB, filter cutoff, or saturation, use the verified primitives in `src-cmajor.library` below.
2. **Use `float64` for phase accumulators and DC-blocker / waveguide state:**
   A `float32` oscillator phase accumulator loses precision over long DAW sessions and causes audible pitch/stepping drift on sub-Hz LFOs and high-Q resonators. Use `libcmajor::dsp::osc::PhaseAccum64`.
3. **Use power-of-2 ring buffers with `& mask`, never `%` modulo:**
   Integer division/modulo (`%`) is 10–25× slower than bitwise `& (N - 1)`. Use `libcmajor::math::interp::readPow2Linear` / `readPow2Hermite` (or `wrap<N>`).
4. **Sleep when idle:**
   Instruments and voices MUST short-circuit heavy DSP when silent (`env <= 1e-6f` and no active gate/excitation) so 50+ native `.clap` instances in FL Studio idle at near-0% CPU.
5. **Sample-rate independence (`44.1 kHz` / `48 kHz` / `96 kHz` / `192 kHz`):**
   Derive every time constant, filter coefficient, smoother alpha, and delay length from `processor.frequency` / `processor.period`. Size delay buffers for at least `96 kHz` (ideally `192 kHz`).
6. **Keep multi-slot DSP in 1 `processor` (avoid 8–12 serial `graph` nodes + `output value <Struct>` buses):**
   Cmajor lowers `graph` execution per-sample, copying every `value <Struct>` bus and zeroing node IO structs on every frame. For multi-slot racks, a single `processor` with compact state structs avoids `~5–10%` baseline graph/cache overhead (see [`doc/cmajor-performance-and-clap-optimization.md`](../doc/cmajor-performance-and-clap-optimization.md)).
7. **Block-rate (`16–32` sample) modulation & staggered periodic bursts:**
   Keep triggers sample-accurate, but run MSEGs, macro modulation, and SVF/vocoder coefficient updates at `16–32`-sample block rate; precompute static filter banks in `init()`; stagger multi-slot FFT hops (`spHopCnt = (slotIdx * 13) & 127`); and skip `SlotTele`/UI redraws when bypassed or silent.

---

## 2. Module Inventory & Measured Accuracy (`-O4`, 48 kHz)

Every number below is **measured directly** by `node src-cmajor.library\tests\verify-library.cjs` against `float64` `std` references:

### `math/` — Zero-Transcendental Math Primitives

| File | Namespace | Symbol | Replaces (Slow) | Measured Max Error (`-O4`) | Cost / Notes |
| :--- | :--- | :--- | :--- | :--- | :--- |
| [`math/fast_trig.cmajor`](math/fast_trig.cmajor) | `libcmajor::math::trig` | `fastSin01(ph01)` / `fastCos01(ph01)` | `sin(2π·p)` / `cos(2π·p)` | **`1.09e-3`** (`-59.3 dB`) | ~5 FMAs, 0 LUT. Ideal for LFOs, chorus, pan mod. |
| [`math/fast_trig.cmajor`](math/fast_trig.cmajor) | `libcmajor::math::trig` | `cycleCos(cycles)` / `cycleSin(cycles)` | `cos(2π·p)` / `sin(2π·p)` | **`6.55e-7`** (`-123.7 dB`) | 9th-order Horner poly. Audio-grade carrier/FM/additive! |
| [`math/fast_trig.cmajor`](math/fast_trig.cmajor) | `libcmajor::math::trig` | `SinLut256` (`prepare`, `sample`, `sampleCos`) | `sin()` / `cos()` | **`7.53e-5`** (`-82.5 dB`) | 1 KB table, branchless `wrap<256>` lerp. |
| [`math/fast_trig.cmajor`](math/fast_trig.cmajor) | `libcmajor::math::trig` | `fastTanHalf(rad)` | `tan(π·fc/fs)` | **`1.07e-5` rel** (`0.001%`) | Padé `[5/4]`, valid up to `0.43·fs`! Use for modulated SVFs. |
| [`math/fast_trig.cmajor`](math/fast_trig.cmajor) | `libcmajor::math::trig` | `TanLut256` (`prepare`, `lookup`) | `tan(π·fc/fs)` | ~`1e-4` | Precomputed cutoff table for fast TPT sweeps. |
| [`math/fast_trig.cmajor`](math/fast_trig.cmajor) | `libcmajor::math::trig` | `QuadratureOsc` (`setFrequency`, `tick`) | `sin()` + `cos()` | Machine eps | 4 muls + 2 adds/sample, periodic Newton renorm (0 `sqrt`). |
| [`math/fast_exp_log.cmajor`](math/fast_exp_log.cmajor) | `libcmajor::math::exp` | `fastExp2(x)` / `fastExp(x)` / `fastExpNeg(x)` | `pow(2, x)` / `exp(x)` | **`7.78e-5` rel** (`0.13¢`) | `POW2_INT_F[25]` + deg-4 poly, branchless across `[-12, +12]` oct. |
| [`math/fast_exp_log.cmajor`](math/fast_exp_log.cmajor) | `libcmajor::math::exp` | `dBToGainFast(db)` | `pow(10, db/20)` | `< 0.002 dB` | Returns exact `0.0f` below `-100 dB`. |
| [`math/fast_exp_log.cmajor`](math/fast_exp_log.cmajor) | `libcmajor::math::exp` | `midiToFreqFast(note)` | `440*pow(2,(n-69)/12)` | **`< 0.14 cents`** | Fractional MIDI notes / pitch bend supported. |
| [`math/fast_exp_log.cmajor`](math/fast_exp_log.cmajor) | `libcmajor::math::exp` | `onePoleAlphaFast` / `onePoleAlphaBilinear` | `1 - exp(-2π·fc/fs)` | `< 0.02%` / bilinear | Audio-rate modulated 1-pole cutoff without `exp()`. |
| [`math/fast_exp_log.cmajor`](math/fast_exp_log.cmajor) | `libcmajor::math::exp` | `Pow2Lut64` (`prepare`, `pow2`) | `float64 pow(2, x)` | **`8.80e-7` rel** (`0.0015¢`) | `float64` 256-pt fractional LUT across 24 octaves. |
| [`math/fast_saturators.cmajor`](math/fast_saturators.cmajor) | `libcmajor::math::sat` | `softClip` / `softClipStereo` | `tanh(x)` | Smooth `x/(1+|x|)` | 1 div, `C¹`, `f'(0)=1`, strictly `(-1, 1)`. Great in feedback loops. |
| [`math/fast_saturators.cmajor`](math/fast_saturators.cmajor) | `libcmajor::math::sat` | `fastTanh` / `fastTanhStereo` | `tanh(x)` | **`2.35e-2`** | Padé `[3/2]`, exact `±1` at `|x| >= 3`. Fast warm drive. |
| [`math/fast_saturators.cmajor`](math/fast_saturators.cmajor) | `libcmajor::math::sat` | `fastTanhAccurate` | `tanh(x)` | **`9.59e-5`** (`-80.4 dB`) | Padé `[7/6]` Lambert CF, monotonic `[-1, 1]`, zero overshoot! |
| [`math/fast_saturators.cmajor`](math/fast_saturators.cmajor) | `libcmajor::math::sat` | `cubicSoftClip(x)` | `tanh(x)` | `C¹`, hits `±1` at `1.5` | **Zero divisions!** Pure 2-FMA polynomial. |
| [`math/fast_saturators.cmajor`](math/fast_saturators.cmajor) | `libcmajor::math::sat` | `opAmpDrive(x, drive)` | Asymmetric diode/op-amp | Smooth even+odd | NJM4558-style warm saturation, bypassed when `drive <= 0.001`. |
| [`math/fast_saturators.cmajor`](math/fast_saturators.cmajor) | `libcmajor::math::sat` | `wavefoldTriangle(x)` | `sin(drive * x)` fold | Exact triangle fold | Branchless West-Coast wavefolder, zero trig. |
| [`math/fast_interp.cmajor`](math/fast_interp.cmajor) | `libcmajor::math::interp` | `lerp`, `smoothstep`, `cubicHermite`, `cubicHermiteStereo`, `readPow2Linear`, `readPow2Hermite` | Ad-hoc delay taps | `C¹` Catmull-Rom | Scalar & `float<2>` SIMD-friendly interpolators + `& mask` taps. |

### `dsp/` — Filters, Oscillators, Smoothers & Noise

| File | Namespace | Symbols | Highlights |
| :--- | :--- | :--- | :--- |
| [`dsp/filters_svf.cmajor`](dsp/filters_svf.cmajor) | `libcmajor::dsp::filters` | `SvfCoeffs`, `calcSvfFast`, `calcSvfExact`, `SvfMono`, `SvfStereo`, `DcBlockerMono`, `DcBlockerStereo`, `ThiranAllpass1`, `OnePoleMono` | Unconditionally stable Cytomic TPT SVF (audio-rate safe via `svfFastTan`), `float64` 15 Hz DC blockers, and flat-magnitude 1st-order Thiran allpass fractional delay for high-register waveguides. |
| [`dsp/oscillators.cmajor`](dsp/oscillators.cmajor) | `libcmajor::dsp::osc` | `polyBlep`, `polyBlep64`, `polyBlepSaw`, `polyBlepPulse`, `ModalResonator`, `PhaseAccum64` | Anti-aliased PolyBLEP waveforms + damped 2D complex-phasor `ModalResonator` (4 muls + 2 adds/sample, exact exponential decay, Nyquist fadeout). |
| [`dsp/smoothing.cmajor`](dsp/smoothing.cmajor) | `libcmajor::dsp::smooth` | `calcAlpha`, `ExpSmoother`, `ExpSmootherStereo`, `SlewLimiter` | Sample-rate independent exponential smoothers & asymmetric attack/release envelope follower. |
| [`dsp/noise_prng.cmajor`](dsp/noise_prng.cmajor) | `libcmajor::dsp::noise` | `hash01`, `LcgRng`, `Xorshift32`, `PinkNoiseFilter` | Zero-division PRNGs (Xorshift32 uses zero multiplications!) + Paul Kellet 3-stage pink filter. |
| [`dsp/star_cloud.cmajor`](dsp/star_cloud.cmajor) | `libcmajor::dsp::starcloud` | `StarCloudParams`, `StarCloudEngine` | Expanded 240-prime StarChild cloud (`131072` stereo pow2 buffer, hypervibrato, Groove Wear, Star Grit, feedback, freeze). |
| [`dsp/granular_delay.cmajor`](dsp/granular_delay.cmajor) | `libcmajor::dsp::granular` | `GranularParams`, `GranularEngine`, `quantizeSemitone` | 12-voice stereo granular delay (`262144` pow2 buffer, Stretch scrub/retrigger, Scale quantizer, zero-trig window shaper, reverse modes). |
| [`dsp/portal_mod_comp.cmajor`](dsp/portal_mod_comp.cmajor) | `libcmajor::dsp::portalmod` | `syncDivToHz`, `PortalModulator`, `MasterBusChain` | Tempo sync divisions (`1/32..1/1`), LFO/Env/S&H modulator with Humanize, and Master HP/LP SVFs + 6 dB soft-knee compressor. |
| [`dsp/portal_fx_slots.cmajor`](dsp/portal_fx_slots.cmajor) | `libcmajor::dsp::portalfx` | `PortalFxSlot` | 7-mode stereo multi-FX slot (`BitReducer`, `Chorus`, `Distortion`, `SVF Filter`, `Phaser`, `PrimeReverb`, `StereoDelay`). |

### `midi/` — Voice & MIDI Utilities

| File | Namespace | Symbols | Highlights |
| :--- | :--- | :--- | :--- |
| [`midi/voice_utils.cmajor`](midi/voice_utils.cmajor) | `libcmajor::midi` | `HeldNote`, `MonoHeldStack`, `velocityCurve` | Compact `O(activeNotes)` monophonic legato stack with channel isolation, same-key press counting, last-note priority, CC64 sustain, CC123 release, and `pow()`-free velocity shaping. |

---

## 3. Common Cmajor Mistakes Other AIs Make (Avoid These!)

| Mistake | Why It Fails / Hurts Performance | Correct Pattern |
| :--- | :--- | :--- |
| Naming a `struct` method `init()` or `advance()` | Cmajor reserves `init()` and `advance()` as processor intrinsics (`error: The init() function cannot be called from user code`). | Name struct methods `prepare()`, `reset()`, `step()`, or `tick()`. |
| Using default parameter values on functions (`void f(float x = 1.0f)`) | Cmajor forbids default values on function args (only namespace/processor template parameters allow defaults). | Provide overloaded functions (`void f(float x)` + `void f()`). |
| Calling `pow`, `exp`, `sin`, `cos`, `tan`, `tanh`, `log`, `sqrt` inside `loop {}` | Kills CPU, blocks AVX2 auto-vectorization, triggers Stage 1 hot-path warnings, and risks NaN under `-O4` (`/fp:fast`). | Hoist into `init()`/`event`, or call `libcmajor::math::*`. |
| Sign error on parabolic sine (`4*x*(1-|x|)` on `x = 2*p - 1`) | Produces **`-sin(2π·p)`** (180° inverted)! | Always use `libcmajor::math::trig::fastSin01(p)` (verified against `std::sin`). |
| Clamping Padé `[5/4]` `tanh` at `4.97` without `[7/6]` | Overshoots `1.007` near `x = 4.5` (can destabilize feedback loops!). | Use `libcmajor::math::sat::fastTanh` (`[3/2]`) or `fastTanhAccurate` (`[7/6]`, verified `< 9.6e-5` error, zero overshoot). |
| Scanning `for (wrap<640> i)` on every NoteOff | Wastes `O(640)` work per MIDI event. | Use `libcmajor::midi::MonoHeldStack` (`O(activeNotes)`). |
| Modulo `%` on delay buffer indices | Slow integer division inside audio loop. | Power-of-2 buffer + `& mask` (`readPow2Linear` / `readPow2Hermite`). |
| Assuming `cmaj render` outputs audio on frame `0` | `cmaj render` compiles JIT asynchronously (~20k zero lead-in frames before audio begins). | Always include a lead-in (`>= 1.0s` / `48000` frames) or sync marker in automated WAV tests. |

---

## 4. How to Use `src-cmajor.library` in Plugins

Every module is **zero-dependency** (depends only on Cmajor built-ins), so you can include just the file(s) you need in three ways:

### Option A: `// @lib:` Header Directive (Recommended for Single-File Patches)
Add one or more `// @lib:` lines near the top of your `.cmajor` file (within the first 40 lines):
```cmajor
// Preset: FX - Matt - Example Saturator
// @lib: math/fast_saturators.cmajor
// @lib: dsp/filters_svf.cmajor

processor ExampleSaturator [[ main ]]
{
    ...
    libcmajor::dsp::filters::DcBlockerStereo dc;
    void init() { dc.prepare (processor.frequency); }
    void main()
    {
        loop
        {
            out <- dc.tick (libcmajor::math::sat::fastTanhStereo (in * 2.0f));
            advance();
        }
    }
}
```
`local\stage4_build.ps1` automatically detects `// @lib:` directives, stages the referenced library `.cmajor` files into the `.cmajorpatch` `"source"` array, AND tracks their timestamps in `var\build\stage4-manifest.json` so editing a library file triggers incremental rebuilds of dependent plugins!

### Option B: Multi-Source `.cmajorpatch`
Reference the library files directly in `"source": [...]` (see [`tests/verify_library.cmajorpatch`](tests/verify_library.cmajorpatch)):
```json
"source": [
    "../../../src-cmajor.library/math/fast_trig.cmajor",
    "../../../src-cmajor.library/dsp/filters_svf.cmajor",
    "GEN - Matt - MySynth.cmajor"
]
```

### Option C: Standalone Copy-In (for Self-Contained Single-File Distribution)
Copy the exact verified function/struct verbatim from `src-cmajor.library` (keep the comment citing its source path so static analysis recognizes it as canonical library code).

---

## 5. Verifying the Library

Whenever you add or modify any module in `src-cmajor.library`, run:
```cmd
node src-cmajor.library\tests\verify-library.cjs
```
This compiles all library modules together at both `-O3` and `-O4`, renders a 48 kHz test pass, verifies `0` NaN/Inf, checks every math approximation against strict error ceilings, and validates the MIDI `MonoHeldStack` state machine.

## Native sample support

[samples/SamplePool.h](samples/SamplePool.h) is a C++17 extension for generated CLAP hosts. It provides folder enumeration, browser drop caching, CHOC WAV/FLAC decoding, weak reuse of decoded PCM and a block-boundary bank exchange. A bank must have a previous pointer for retirement. One loader publishes banks, one audio thread calls beginBlock, and the loader reclaims retired banks. The last retired bank may live until another publish or shutdown. See [Fell](../src-cmajor.2027/Generators/DK/Fell/README.md) for the first consumer. Keep this out of Cmajor @lib source lists.
