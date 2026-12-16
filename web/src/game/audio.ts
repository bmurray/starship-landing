// Synthesized sound: engines, wind, sonic boom, catch clank, explosion, score
// stings and a quiet cinematic pad. No audio files.

type AudioSessionNavigator = Navigator & { audioSession?: { type: string } };

export class Sound {
  private ctx: AudioContext | null = null;
  private master!: GainNode;
  private sfx!: GainNode;
  private noise!: AudioBuffer;
  private engineGain!: GainNode;
  private engineFilter!: BiquadFilterNode;
  private crackleGain!: GainNode;
  private subGain!: GainNode;
  private windGain!: GainNode;
  private windFilter!: BiquadFilterNode;
  private padGain!: GainNode;
  private padOsc: OscillatorNode[] = [];
  private padFilter!: BiquadFilterNode;
  private chordIndex = 0;
  private chordTimer = 0;
  muted = false;

  /** Must be called from a user gesture (iOS). */
  unlock(): void {
    if (this.ctx) {
      void this.ctx.resume();
      return;
    }
    const nav = navigator as AudioSessionNavigator;
    if (nav.audioSession) nav.audioSession.type = "playback"; // play with the iOS silent switch on
    const ctx = new AudioContext({ latencyHint: "interactive" });
    this.ctx = ctx;
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -14;
    comp.ratio.value = 4;
    this.master = ctx.createGain();
    this.master.gain.value = this.muted ? 0 : 0.9;
    this.master.connect(comp).connect(ctx.destination);
    this.sfx = ctx.createGain();
    this.sfx.connect(this.master);

    // 4 s of noise, brown-ish and white mixed per use.
    const len = ctx.sampleRate * 4;
    this.noise = ctx.createBuffer(1, len, ctx.sampleRate);
    const d = this.noise.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
    const brown = ctx.createBuffer(1, len, ctx.sampleRate);
    const b = brown.getChannelData(0);
    let last = 0;
    for (let i = 0; i < len; i++) {
      last = (last + 0.02 * (Math.random() * 2 - 1)) / 1.02;
      b[i] = last * 3.5;
    }

    // engine roar: brown noise through a lowpass that opens with throttle
    const eng = ctx.createBufferSource();
    eng.buffer = brown;
    eng.loop = true;
    this.engineFilter = ctx.createBiquadFilter();
    this.engineFilter.type = "lowpass";
    this.engineFilter.frequency.value = 200;
    this.engineGain = ctx.createGain();
    this.engineGain.gain.value = 0;
    eng.connect(this.engineFilter).connect(this.engineGain).connect(this.master);
    eng.start();

    // raptor crackle: white noise bandpassed and chopped
    const crk = ctx.createBufferSource();
    crk.buffer = this.noise;
    crk.loop = true;
    const bp = ctx.createBiquadFilter();
    bp.type = "bandpass";
    bp.frequency.value = 900;
    bp.Q.value = 0.7;
    this.crackleGain = ctx.createGain();
    this.crackleGain.gain.value = 0;
    crk.connect(bp).connect(this.crackleGain).connect(this.master);
    crk.start();

    // sub rumble
    const sub = ctx.createOscillator();
    sub.type = "sine";
    sub.frequency.value = 38;
    this.subGain = ctx.createGain();
    this.subGain.gain.value = 0;
    sub.connect(this.subGain).connect(this.master);
    sub.start();

    // wind
    const wind = ctx.createBufferSource();
    wind.buffer = this.noise;
    wind.loop = true;
    this.windFilter = ctx.createBiquadFilter();
    this.windFilter.type = "bandpass";
    this.windFilter.frequency.value = 400;
    this.windFilter.Q.value = 0.5;
    this.windGain = ctx.createGain();
    this.windGain.gain.value = 0;
    wind.connect(this.windFilter).connect(this.windGain).connect(this.master);
    wind.start();

    // ambient pad
    this.padFilter = ctx.createBiquadFilter();
    this.padFilter.type = "lowpass";
    this.padFilter.frequency.value = 700;
    this.padGain = ctx.createGain();
    this.padGain.gain.value = 0;
    this.padFilter.connect(this.padGain).connect(this.master);
    for (let i = 0; i < 4; i++) {
      const o = ctx.createOscillator();
      o.type = "sawtooth";
      o.detune.value = (i - 1.5) * 7;
      const g = ctx.createGain();
      g.gain.value = 0.25;
      o.connect(g).connect(this.padFilter);
      o.start();
      this.padOsc.push(o);
    }
    this.setChord(0, 0.01);
    this.padGain.gain.setTargetAtTime(0.05, ctx.currentTime, 2);
  }

  setMuted(m: boolean): void {
    this.muted = m;
    if (this.ctx) this.master.gain.setTargetAtTime(m ? 0 : 0.9, this.ctx.currentTime, 0.05);
  }

  suspend(): void {
    void this.ctx?.suspend();
  }
  resume(): void {
    void this.ctx?.resume();
  }

  // D minor-ish progression in low register; frequencies of 4 voices.
  private chords = [
    [73.42, 110, 146.83, 174.61],
    [58.27, 87.31, 116.54, 174.61],
    [65.41, 98, 130.81, 164.81],
    [55, 82.41, 110, 164.81],
  ];

  private setChord(i: number, glide: number): void {
    if (!this.ctx) return;
    const ch = this.chords[i % this.chords.length];
    this.padOsc.forEach((o, k) => o.frequency.setTargetAtTime(ch[k], this.ctx!.currentTime, glide));
  }

  /** Per-frame: engine throttle 0..1, airspeed m/s, slow-mo factor (1 normal), music intensity 0..1. */
  update(dt: number, throttle: number, airspeed: number, timeScale: number, music: number, proximity: number): void {
    const ctx = this.ctx;
    if (!ctx) return;
    const t = ctx.currentTime;
    const slow = Math.min(1, timeScale);
    const near = 0.35 + 0.65 * proximity;
    this.engineGain.gain.setTargetAtTime(throttle * 0.75 * near, t, 0.05);
    this.engineFilter.frequency.setTargetAtTime(120 + throttle * 700 * (0.3 + 0.7 * slow), t, 0.05);
    this.crackleGain.gain.setTargetAtTime(throttle * (0.06 + Math.random() * 0.1) * near * slow, t, 0.01);
    this.subGain.gain.setTargetAtTime(throttle * 0.5 * near, t, 0.08);
    const w = Math.min(1, airspeed / 160);
    this.windGain.gain.setTargetAtTime(w * w * 0.25 * (0.5 + 0.5 * slow), t, 0.1);
    this.windFilter.frequency.setTargetAtTime(250 + w * 900 * slow, t, 0.1);
    this.padGain.gain.setTargetAtTime(0.03 + music * 0.06, t, 0.8);
    this.padFilter.frequency.setTargetAtTime(500 + music * 1400, t, 0.8);
    this.chordTimer += dt;
    if (this.chordTimer > 6) {
      this.chordTimer = 0;
      this.chordIndex++;
      this.setChord(this.chordIndex, 1.2);
    }
  }

  private burst(opts: { dur: number; freq: number; endFreq?: number; gain: number; type?: BiquadFilterType; q?: number; delay?: number; attack?: number }): void {
    const ctx = this.ctx;
    if (!ctx) return;
    const t = ctx.currentTime + (opts.delay ?? 0);
    const src = ctx.createBufferSource();
    src.buffer = this.noise;
    src.playbackRate.value = 0.5 + Math.random() * 0.5;
    const f = ctx.createBiquadFilter();
    f.type = opts.type ?? "lowpass";
    f.Q.value = opts.q ?? 0.7;
    f.frequency.setValueAtTime(opts.freq, t);
    if (opts.endFreq) f.frequency.exponentialRampToValueAtTime(opts.endFreq, t + opts.dur);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(opts.gain, t + (opts.attack ?? 0.005));
    g.gain.exponentialRampToValueAtTime(0.0001, t + opts.dur);
    src.connect(f).connect(g).connect(this.sfx);
    src.start(t, Math.random() * 2);
    src.stop(t + opts.dur + 0.1);
  }

  private tone(freq: number, dur: number, gain: number, type: OscillatorType = "sine", delay = 0, endFreq?: number): void {
    const ctx = this.ctx;
    if (!ctx) return;
    const t = ctx.currentTime + delay;
    const o = ctx.createOscillator();
    o.type = type;
    o.frequency.setValueAtTime(freq, t);
    if (endFreq) o.frequency.exponentialRampToValueAtTime(endFreq, t + dur);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(gain, t + 0.01);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g).connect(this.sfx);
    o.start(t);
    o.stop(t + dur + 0.05);
  }

  /** The booster's sonic boom: a sharp double thump (plus a third, fainter). */
  sonicBoom(): void {
    [0, 0.22, 0.5].forEach((d, i) => {
      const k = i === 2 ? 0.5 : 1;
      this.burst({ dur: 0.9, freq: 2400, endFreq: 90, gain: 1.4 * k, delay: d, attack: 0.002 });
      this.tone(70, 0.6, 0.9 * k, "sine", d, 28);
    });
  }

  /** Metal on metal: inharmonic partials plus a thud. */
  clank(): void {
    [180, 431, 797, 1213, 1777].forEach((f, i) => this.tone(f, 1.6 - i * 0.2, 0.22 / (i + 1), "triangle"));
    this.tone(55, 0.8, 0.9, "sine", 0, 30);
    this.burst({ dur: 0.4, freq: 3500, endFreq: 400, gain: 0.6, type: "bandpass", q: 2 });
    this.burst({ dur: 2.5, freq: 900, endFreq: 200, gain: 0.25, type: "highpass", delay: 0.3, attack: 0.3 }); // steam hiss
  }

  explosion(): void {
    this.burst({ dur: 3.5, freq: 1800, endFreq: 60, gain: 1.6, attack: 0.003 });
    this.burst({ dur: 1.5, freq: 400, endFreq: 40, gain: 1.2, delay: 0.05 });
    this.tone(60, 2, 1.0, "sine", 0, 20);
  }

  touchdown(): void {
    this.tone(48, 0.9, 0.9, "sine", 0, 28);
    this.burst({ dur: 2.2, freq: 700, endFreq: 150, gain: 0.5, attack: 0.05 });
  }

  ignition(): void {
    this.burst({ dur: 0.7, freq: 300, endFreq: 2000, gain: 0.7, attack: 0.05 });
    this.tone(90, 0.5, 0.5, "sine", 0, 45);
  }

  whoosh(): void {
    this.burst({ dur: 1.8, freq: 300, endFreq: 1800, gain: 0.35, type: "bandpass", q: 1.2, attack: 0.8 });
  }

  click(): void {
    this.tone(880, 0.08, 0.12, "square");
  }

  warn(): void {
    this.tone(1046, 0.12, 0.12, "square");
    this.tone(1046, 0.12, 0.12, "square", 0.18);
  }

  /** Rising major chord for a success. */
  triumph(): void {
    [261.63, 329.63, 392, 523.25, 659.25].forEach((f, i) => {
      this.tone(f, 3.5, 0.08, "sawtooth", i * 0.09);
      this.tone(f / 2, 3.5, 0.06, "triangle", i * 0.09);
    });
  }

  failure(): void {
    [220, 207.65, 174.61].forEach((f, i) => this.tone(f, 1.4, 0.07, "sawtooth", i * 0.35));
  }
}
