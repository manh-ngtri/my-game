/**
 * Shadow Fight: Web Edition
 * HTML5 Canvas 2D • Không thư viện ngoài • 60 FPS ổn định
 *
 * Modules:
 * 1. AudioEngine     — Âm thanh tổng hợp Web Audio API (whoosh, clang, thud, gong, heartbeat)
 * 2. Data            — Vũ khí, 3 sàn đấu thủy mặc parallax, đối thủ & boss
 * 3. VerletCloth     — Vật lý dây/vải mềm cho dải băng Ninja & áo choàng Quỷ Vương
 * 4. Skeleton & IK   — Dựng khung xương 2D + giải IK 2 đoạn + vẽ bóng đen có viền sáng rim light
 * 5. Combat & AI     — Hitbox thực tế theo mũi vũ khí/bàn chân, combo, đỡ đòn, lăn né, tuyệt chiêu
 * 6. Arena & Loop    — Vẽ nền parallax, mưa/lá/đèn lồng, phản chiếu mặt nước, hitstop, slow-mo K.O.
 */
(function () {
  "use strict";

  const WORLD_W = 1280;
  const WORLD_H = 720;
  const GROUND_Y = 588;
  const ARENA_LEFT = 95;
  const ARENA_RIGHT = WORLD_W - 95;

  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const lerp = (a, b, t) => a + (b - a) * t;
  const rand = (a, b) => a + Math.random() * (b - a);

  // Khoảng cách từ điểm (px,py) đến đoạn thẳng (ax,ay)-(bx,by)
  function pointToSegDist(px, py, ax, ay, bx, by) {
    const abx = bx - ax;
    const aby = by - ay;
    const lenSq = abx * abx + aby * aby || 1;
    const t = clamp(((px - ax) * abx + (py - ay) * aby) / lenSq, 0, 1);
    const cx = ax + abx * t;
    const cy = ay + aby * t;
    return { dist: Math.hypot(px - cx, py - cy), cx, cy };
  }

  // Giải IK 2 khớp đơn giản (ví dụ: háng -> gối -> mắt cá)
  function solveIK(rootX, rootY, targetX, targetY, len1, len2, bendDir) {
    const dx = targetX - rootX;
    const dy = targetY - rootY;
    const maxR = Math.max(0.01, len1 + len2 - 0.5);
    const minR = Math.abs(len1 - len2) + 0.5;
    const dist = clamp(Math.hypot(dx, dy), minR, maxR);
    const baseAngle = Math.atan2(dy, dx);
    const cosA = clamp((len1 * len1 + dist * dist - len2 * len2) / (2 * len1 * dist), -1, 1);
    const angle = baseAngle + bendDir * Math.acos(cosA);
    const midX = rootX + Math.cos(angle) * len1;
    const midY = rootY + Math.sin(angle) * len1;
    const endX = rootX + (dx / (Math.hypot(dx, dy) || 1)) * dist;
    const endY = rootY + (dy / (Math.hypot(dx, dy) || 1)) * dist;
    return { midX, midY, endX, endY };
  }

  // ===================== MODULE 1: AUDIO ENGINE =====================
  class AudioEngine {
    constructor() {
      this.ctx = null;
      this.master = null;
      this.enabled = true;
      this.heartbeatTimer = 0;
    }

    init() {
      if (this.ctx) {
        if (this.ctx.state === "suspended") this.ctx.resume().catch(() => {});
        return;
      }
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return;
      this.ctx = new AC();
      this.master = this.ctx.createGain();
      this.master.gain.value = this.enabled ? 0.5 : 0;
      this.master.connect(this.ctx.destination);
    }

    toggle() {
      this.enabled = !this.enabled;
      if (this.master && this.ctx) {
        this.master.gain.setTargetAtTime(this.enabled ? 0.5 : 0, this.ctx.currentTime, 0.03);
      }
      return this.enabled;
    }

    _noiseBurst(dur, filterFreq, endFreq, vol, type = "bandpass") {
      if (!this.ctx || !this.enabled) return;
      const now = this.ctx.currentTime;
      const n = Math.max(1, Math.floor(this.ctx.sampleRate * dur));
      const buf = this.ctx.createBuffer(1, n, this.ctx.sampleRate);
      const data = buf.getChannelData(0);
      for (let i = 0; i < n; i++) data[i] = (Math.random() * 2 - 1) * (1 - i / n);
      const src = this.ctx.createBufferSource();
      src.buffer = buf;
      const f = this.ctx.createBiquadFilter();
      f.type = type;
      f.frequency.setValueAtTime(filterFreq, now);
      f.frequency.exponentialRampToValueAtTime(Math.max(40, endFreq), now + dur);
      f.Q.value = type === "bandpass" ? 1.8 : 0.8;
      const g = this.ctx.createGain();
      g.gain.setValueAtTime(vol, now);
      g.gain.exponentialRampToValueAtTime(0.001, now + dur);
      src.connect(f);
      f.connect(g);
      g.connect(this.master);
      src.start(now);
      src.stop(now + dur + 0.02);
    }

    whoosh(pitch = 1) {
      this._noiseBurst(0.16, 1400 * pitch, 260, 0.24, "bandpass");
    }

    hit(heavy = false, crit = false) {
      if (!this.ctx || !this.enabled) return;
      const now = this.ctx.currentTime;
      const osc = this.ctx.createOscillator();
      const g = this.ctx.createGain();
      osc.type = crit ? "sawtooth" : "sine";
      osc.frequency.setValueAtTime(crit ? 220 : heavy ? 155 : 195, now);
      osc.frequency.exponentialRampToValueAtTime(crit ? 34 : 46, now + (heavy ? 0.22 : 0.13));
      g.gain.setValueAtTime(crit ? 0.45 : heavy ? 0.34 : 0.24, now);
      g.gain.exponentialRampToValueAtTime(0.001, now + (heavy ? 0.24 : 0.15));
      osc.connect(g);
      g.connect(this.master);
      osc.start(now);
      osc.stop(now + 0.26);
      this._noiseBurst(heavy ? 0.14 : 0.08, heavy ? 900 : 1200, 120, crit ? 0.42 : 0.26, "lowpass");
    }

    clang() {
      if (!this.ctx || !this.enabled) return;
      const now = this.ctx.currentTime;
      [980, 1475, 2210].forEach((freq, i) => {
        const osc = this.ctx.createOscillator();
        const g = this.ctx.createGain();
        osc.type = i === 0 ? "square" : "triangle";
        osc.frequency.setValueAtTime(freq, now);
        osc.frequency.exponentialRampToValueAtTime(freq * 0.88, now + 0.22);
        g.gain.setValueAtTime(0.14 / (i + 1), now);
        g.gain.exponentialRampToValueAtTime(0.001, now + 0.24);
        osc.connect(g);
        g.connect(this.master);
        osc.start(now);
        osc.stop(now + 0.25);
      });
    }

    shuriken() {
      this._noiseBurst(0.1, 3400, 900, 0.18, "bandpass");
    }

    shadowMagic() {
      if (!this.ctx || !this.enabled) return;
      const now = this.ctx.currentTime;
      const osc = this.ctx.createOscillator();
      const g = this.ctx.createGain();
      osc.type = "sawtooth";
      osc.frequency.setValueAtTime(110, now);
      osc.frequency.exponentialRampToValueAtTime(520, now + 0.16);
      osc.frequency.exponentialRampToValueAtTime(75, now + 0.5);
      g.gain.setValueAtTime(0.28, now);
      g.gain.exponentialRampToValueAtTime(0.001, now + 0.52);
      osc.connect(g);
      g.connect(this.master);
      osc.start(now);
      osc.stop(now + 0.55);
      this._noiseBurst(0.35, 1900, 220, 0.28, "bandpass");
    }

    gong(deep = false) {
      if (!this.ctx || !this.enabled) return;
      const now = this.ctx.currentTime;
      const base = deep ? 110 : 148;
      [base, base * 1.49, base * 2.02, base * 2.66].forEach((freq, i) => {
        const osc = this.ctx.createOscillator();
        const g = this.ctx.createGain();
        osc.type = "sine";
        osc.frequency.setValueAtTime(freq, now);
        osc.frequency.exponentialRampToValueAtTime(freq * 0.96, now + 1.8);
        g.gain.setValueAtTime(0.22 / (i + 1), now);
        g.gain.exponentialRampToValueAtTime(0.0008, now + 1.85);
        osc.connect(g);
        g.connect(this.master);
        osc.start(now);
        osc.stop(now + 1.9);
      });
    }

    heartbeat() {
      if (!this.ctx || !this.enabled) return;
      const now = this.ctx.currentTime;
      [0, 0.17].forEach((delay, idx) => {
        const osc = this.ctx.createOscillator();
        const g = this.ctx.createGain();
        osc.type = "sine";
        osc.frequency.setValueAtTime(idx === 0 ? 72 : 58, now + delay);
        osc.frequency.exponentialRampToValueAtTime(34, now + delay + 0.12);
        g.gain.setValueAtTime(idx === 0 ? 0.22 : 0.15, now + delay);
        g.gain.exponentialRampToValueAtTime(0.001, now + delay + 0.13);
        osc.connect(g);
        g.connect(this.master);
        osc.start(now + delay);
        osc.stop(now + delay + 0.14);
      });
    }
  }

  // ===================== MODULE 2: DATA (VŨ KHÍ, SÀN ĐẤU, ĐỐI THỦ) =====================
  const WEAPONS = {
    unarmed: {
      name: "TAY KHÔNG",
      length: 0,
      range: 86,
      speed: 1.18,
      dmgMul: 0.95,
      trailColor: "rgba(255, 250, 220, 0.72)",
    },
    katana: {
      name: "KATANA",
      length: 98,
      range: 145,
      speed: 1.0,
      dmgMul: 1.15,
      trailColor: "rgba(255, 244, 196, 0.9)",
    },
    sai: {
      name: "SONG ĐAO SAI",
      length: 52,
      range: 108,
      speed: 1.32,
      dmgMul: 0.88,
      trailColor: "rgba(186, 230, 253, 0.88)",
    },
    staff: {
      name: "GẬY TRƯỜNG",
      length: 138,
      range: 182,
      speed: 0.88,
      dmgMul: 1.06,
      trailColor: "rgba(253, 224, 71, 0.85)",
    },
  };

  const STAGES = [
    {
      name: "VÕ ĐƯỜNG HOÀNG HÔN",
      rim: "rgba(255, 190, 110, 0.65)",
      skyTop: "#3a131c",
      skyMid: "#9c3320",
      skyLow: "#f59e38",
      groundTop: "#1f120d",
      groundBot: "#0d0806",
      enemy: { name: "NINJA BÓNG ĐÊM", weapon: "sai", archetype: "ninja", aiLevel: 0.55 },
      weather: "sunset",
    },
    {
      name: "ĐÊM TRĂNG SÂN ĐÌNH",
      rim: "rgba(186, 230, 253, 0.7)",
      skyTop: "#061024",
      skyMid: "#13294b",
      skyLow: "#2e5480",
      groundTop: "#0e1522",
      groundBot: "#06080f",
      enemy: { name: "SAMURAI BÓNG TRĂNG", weapon: "katana", archetype: "samurai", aiLevel: 0.74 },
      weather: "leaves",
    },
    {
      name: "RỪNG ANH ĐÀO TRONG MƯA",
      rim: "rgba(216, 180, 254, 0.72)",
      skyTop: "#1a1326",
      skyMid: "#3b2c4e",
      skyLow: "#7b6285",
      groundTop: "#16111c",
      groundBot: "#09060d",
      enemy: { name: "QUỶ VƯƠNG (BOSS)", weapon: "katana", archetype: "demon", aiLevel: 0.92 },
      weather: "rain",
    },
  ];

  // ===================== MODULE 3: VERLET CLOTH (ÁO CHOÀNG / KHĂN) =====================
  class VerletCloth {
    constructor(nodes, segLen) {
      this.nodes = [];
      this.segLen = segLen;
      for (let i = 0; i < nodes; i++) {
        this.nodes.push({ x: 0, y: 0, ox: 0, oy: 0 });
      }
    }

    reset(x, y) {
      for (let i = 0; i < this.nodes.length; i++) {
        const nx = x - i * this.segLen;
        this.nodes[i].x = nx;
        this.nodes[i].y = y + i * 2;
        this.nodes[i].ox = nx;
        this.nodes[i].oy = y + i * 2;
      }
    }

    update(anchorX, anchorY, windX, dt) {
      const n = this.nodes;
      n[0].x = anchorX;
      n[0].y = anchorY;

      for (let i = 1; i < n.length; i++) {
        const p = n[i];
        const vx = (p.x - p.ox) * 0.92;
        const vy = (p.y - p.oy) * 0.92;
        p.ox = p.x;
        p.oy = p.y;
        p.x += vx + windX * dt;
        p.y += vy + 460 * dt * dt;
      }

      for (let iter = 0; iter < 5; iter++) {
        n[0].x = anchorX;
        n[0].y = anchorY;
        for (let i = 1; i < n.length; i++) {
          const a = n[i - 1];
          const b = n[i];
          const dx = b.x - a.x;
          const dy = b.y - a.y;
          const d = Math.hypot(dx, dy) || 0.001;
          const diff = (d - this.segLen) / d;
          if (i === 1) {
            b.x -= dx * diff;
            b.y -= dy * diff;
          } else {
            a.x += dx * diff * 0.4;
            a.y += dy * diff * 0.4;
            b.x -= dx * diff * 0.6;
            b.y -= dy * diff * 0.6;
          }
          if (b.y > GROUND_Y - 4) b.y = GROUND_Y - 4;
        }
      }
    }
  }

  // ===================== MODULE 4: TẠO CHIẾN BINH & KHUNG XƯƠNG 2D =====================
  function createFighter(opts) {
    const isBoss = opts.archetype === "demon";
    return {
      id: opts.id,
      name: opts.name,
      isPlayer: opts.isPlayer,
      archetype: opts.archetype || "hero",
      weaponKey: opts.weapon,
      x: opts.x,
      y: GROUND_Y,
      vx: 0,
      vy: 0,
      dir: opts.dir, // 1 = phải, -1 = trái
      hp: isBoss ? 120 : 100,
      maxHp: isBoss ? 120 : 100,
      displayHp: isBoss ? 120 : 100,
      energy: 0,
      roundsWon: 0,
      state: "idle", // idle, walk, jump, flip, crouch, roll, block, attack, throw, shadow, hitstun, knockdown, getup, victory
      stateTime: 0,
      animPhase: Math.random() * Math.PI * 2,
      attackDef: null,
      attackHasHit: false,
      comboStep: 0,
      comboBuffer: false,
      comboCount: 0,
      comboTimer: 0,
      shurikenCd: 0,
      grounded: true,
      flipDir: 1,
      rollDir: 1,
      kdRot: 0,
      flashTimer: 0,
      scale: isBoss ? 1.09 : 1.0,
      headband: new VerletCloth(6, 9),
      cape: isBoss ? new VerletCloth(9, 14) : null,
      slashTrail: [],
      afterimages: [],
      // AI memory
      aiThink: 0.25,
      aiIntent: "approach",
      aiLevel: opts.aiLevel || 0.6,
      lastPose: null,
    };
  }

  // Định nghĩa các đòn đánh (startup, active, recovery, dmg, knockX, knockY, knockdown, type)
  function getAttackDef(fighter, kind, comboStep) {
    const w = WEAPONS[fighter.weaponKey];
    const spd = w.speed;
    if (kind === "light") {
      if (comboStep === 1) {
        return {
          kind: "light",
          step: 1,
          dur: 0.34 / spd,
          activeStart: 0.1 / spd,
          activeEnd: 0.21 / spd,
          dmg: 8 * w.dmgMul,
          knockX: 160,
          knockY: 0,
          strike: fighter.weaponKey === "unarmed" ? "fist" : "weapon",
          knockdown: false,
        };
      }
      if (comboStep === 2) {
        return {
          kind: "light",
          step: 2,
          dur: 0.38 / spd,
          activeStart: 0.11 / spd,
          activeEnd: 0.23 / spd,
          dmg: 10 * w.dmgMul,
          knockX: 210,
          knockY: -80,
          strike: fighter.weaponKey === "unarmed" ? "fist" : "weapon",
          knockdown: false,
        };
      }
      return {
        kind: "light",
        step: 3,
        dur: 0.48 / spd,
        activeStart: 0.15 / spd,
        activeEnd: 0.28 / spd,
        dmg: 14 * w.dmgMul,
        knockX: 390,
        knockY: -260,
        strike: fighter.weaponKey === "unarmed" ? "kick" : "weapon",
        knockdown: true,
      };
    }

    // Đòn nặng (K): đá xoay / bổ mạnh / quét chân
    return {
      kind: "heavy",
      step: 1,
      dur: 0.56 / Math.min(1.15, spd),
      activeStart: 0.18 / Math.min(1.15, spd),
      activeEnd: 0.32 / Math.min(1.15, spd),
      dmg: 16 * w.dmgMul,
      knockX: 460,
      knockY: -310,
      strike: fighter.weaponKey === "staff" ? "weapon" : "kick",
      knockdown: true,
    };
  }

  // Tính toán tọa độ khớp xương 2D & vị trí vũ khí
  function computePose(f) {
    const s = f.scale;
    const d = f.dir;
    const t = f.stateTime;
    const breath = Math.sin(f.animPhase * 2.2) * 3.5;

    let hipX = f.x;
    let hipY = f.y - 82 * s + breath * 0.4;
    let bodyTilt = 0.08 * d;
    let footFX = f.x + 24 * d * s;
    let footFY = GROUND_Y;
    let footBX = f.x - 26 * d * s;
    let footBY = GROUND_Y;
    let handFX = f.x + 32 * d * s;
    let handFY = hipY - 38 * s;
    let handBX = f.x - 10 * d * s;
    let handBY = hipY - 34 * s;
    let weaponAngle = -0.75 * d; // góc hướng mũi vũ khí
    let flipAngle = 0;

    if (f.state === "walk") {
      const cyc = f.animPhase * 9.5;
      hipY = f.y - 80 * s + Math.abs(Math.sin(cyc)) * 6;
      footFX = f.x + Math.sin(cyc) * 34 * s;
      footFY = GROUND_Y - Math.max(0, Math.cos(cyc)) * 18 * s;
      footBX = f.x + Math.sin(cyc + Math.PI) * 34 * s;
      footBY = GROUND_Y - Math.max(0, Math.cos(cyc + Math.PI)) * 18 * s;
      bodyTilt = 0.14 * d;
      weaponAngle = -0.9 * d + Math.sin(cyc) * 0.12;
    } else if (f.state === "crouch") {
      hipY = f.y - 46 * s;
      bodyTilt = 0.25 * d;
      footFX = f.x + 22 * d * s;
      footBX = f.x - 28 * d * s;
      handFX = f.x + 26 * d * s;
      handFY = hipY - 22 * s;
      handBX = f.x - 6 * d * s;
      handBY = hipY - 18 * s;
      weaponAngle = -0.25 * d;
    } else if (f.state === "block") {
      hipY = f.y - 74 * s;
      bodyTilt = -0.06 * d;
      handFX = f.x + 28 * d * s;
      handFY = hipY - 52 * s;
      handBX = f.x + 18 * d * s;
      handBY = hipY - 36 * s;
      weaponAngle = -1.45 * d;
    } else if (f.state === "jump") {
      hipY = f.y - 84 * s;
      footFX = f.x + 22 * d * s;
      footFY = f.y - 18 * s;
      footBX = f.x - 24 * d * s;
      footBY = f.y - 10 * s;
      handFX = f.x + 28 * d * s;
      handFY = hipY - 48 * s;
      weaponAngle = -1.2 * d;
    } else if (f.state === "flip" || f.state === "roll") {
      const p = clamp(t / (f.state === "roll" ? 0.38 : 0.56), 0, 1);
      flipAngle = p * Math.PI * 2 * f.flipDir;
      hipY = f.state === "roll" ? f.y - 34 * s : f.y - 76 * s;
      footFX = f.x + 16 * d * s;
      footFY = hipY + 26 * s;
      footBX = f.x - 16 * d * s;
      footBY = hipY + 24 * s;
      handFX = f.x + 16 * d * s;
      handFY = hipY - 14 * s;
      handBX = f.x - 10 * d * s;
      handBY = hipY - 10 * s;
    } else if (f.state === "attack" && f.attackDef) {
      const ad = f.attackDef;
      const p = clamp(t / ad.dur, 0, 1);
      const swing = p < ad.activeStart / ad.dur
        ? -Math.sin((p / (ad.activeStart / ad.dur)) * Math.PI * 0.5)
        : Math.sin(clamp((p - ad.activeStart / ad.dur) / 0.32, 0, 1) * Math.PI * 0.5);

      if (ad.strike === "kick") {
        // Đá xoay / đá cao uy lực
        bodyTilt = -0.28 * d * swing;
        hipY = f.y - 84 * s;
        footFX = f.x + lerp(22, 82, Math.max(0, swing)) * d * s;
        footFY = lerp(GROUND_Y, hipY - (ad.kind === "heavy" ? 32 : 12) * s, Math.max(0, swing));
        handFX = f.x - 16 * d * s;
        handFY = hipY - 26 * s;
        weaponAngle = -2.2 * d;
      } else if (ad.step === 1) {
        // Chém ngang / đấm thẳng nhanh
        bodyTilt = 0.24 * d * swing;
        handFX = f.x + lerp(-12, 60, Math.max(0, swing + 0.2)) * d * s;
        handFY = hipY - lerp(44, 34, Math.max(0, swing)) * s;
        weaponAngle = lerp(-2.2, 0.2, clamp(swing * 0.65 + 0.5, 0, 1)) * d;
      } else if (ad.step === 2) {
        // Chém ngược từ dưới lên
        bodyTilt = 0.2 * d * swing;
        handFX = f.x + lerp(8, 56, Math.max(0, swing + 0.2)) * d * s;
        handFY = hipY - lerp(12, 58, Math.max(0, swing + 0.1)) * s;
        weaponAngle = lerp(0.9, -1.65, clamp(swing * 0.65 + 0.5, 0, 1)) * d;
      } else {
        // Đòn kết liễu bổ từ trên xuống!
        bodyTilt = 0.36 * d * swing;
        hipY = f.y - lerp(84, 72, Math.max(0, swing)) * s;
        handFX = f.x + lerp(-8, 62, Math.max(0, swing + 0.2)) * d * s;
        handFY = hipY - lerp(82, 16, Math.max(0, swing + 0.15)) * s;
        weaponAngle = lerp(-2.4, 0.55, clamp(swing * 0.65 + 0.5, 0, 1)) * d;
      }
    } else if (f.state === "throw") {
      const p = clamp(t / 0.28, 0, 1);
      bodyTilt = 0.26 * d;
      handFX = f.x + lerp(-18, 54, p) * d * s;
      handFY = hipY - 40 * s;
    } else if (f.state === "shadow") {
      // Tuyệt chiêu lướt chém bóng tối!
      bodyTilt = 0.55 * d;
      hipY = f.y - 68 * s;
      handFX = f.x + 62 * d * s;
      handFY = hipY - 26 * s;
      footBX = f.x - 44 * d * s;
      footFX = f.x + 36 * d * s;
      weaponAngle = 0.08 * d;
    } else if (f.state === "hitstun") {
      bodyTilt = -0.34 * d;
      hipY = f.y - 78 * s;
      handFX = f.x - 16 * d * s;
      handFY = hipY - 48 * s;
      weaponAngle = -1.9 * d;
    } else if (f.state === "knockdown") {
      flipAngle = f.kdRot;
      hipY = f.y - 16 * s;
      footFX = f.x - 36 * d * s;
      footFY = GROUND_Y - 8;
      footBX = f.x - 28 * d * s;
      footBY = GROUND_Y - 6;
      handFX = f.x + 28 * d * s;
      handFY = GROUND_Y - 14;
      handBX = f.x + 12 * d * s;
      handBY = GROUND_Y - 12;
      weaponAngle = 0.1 * d;
    } else if (f.state === "getup") {
      const p = clamp(t / 0.45, 0, 1);
      hipY = lerp(f.y - 22 * s, f.y - 82 * s, p);
      bodyTilt = lerp(0.8 * d, 0.08 * d, p);
      handBX = f.x - 14 * d * s;
      handBY = GROUND_Y - 2;
      weaponAngle = -0.8 * d;
    } else if (f.state === "victory") {
      hipY = f.y - 84 * s;
      bodyTilt = -0.05 * d;
      handFX = f.x + 24 * d * s;
      handFY = hipY - 72 * s;
      weaponAngle = -1.35 * d;
    }

    // Dựng các khớp từ hông
    const chestX = hipX + Math.sin(bodyTilt) * 48 * s;
    const chestY = hipY - Math.cos(bodyTilt) * 48 * s;
    const neckX = chestX + Math.sin(bodyTilt) * 10 * s;
    const neckY = chestY - Math.cos(bodyTilt) * 10 * s;
    const headX = neckX + Math.sin(bodyTilt * 0.7) * 14 * s;
    const headY = neckY - Math.cos(bodyTilt * 0.7) * 14 * s;

    const shoulderFX = chestX + 7 * d * s;
    const shoulderFY = chestY + 2 * s;
    const shoulderBX = chestX - 7 * d * s;
    const shoulderBY = chestY + 2 * s;

    // IK 2 đoạn cho tay & chân
    const armF = solveIK(shoulderFX, shoulderFY, handFX, handFY, 28 * s, 28 * s, d);
    const armB = solveIK(shoulderBX, shoulderBY, handBX, handBY, 28 * s, 28 * s, d);
    const legF = solveIK(hipX + 5 * d * s, hipY, footFX, footFY, 40 * s, 40 * s, -d);
    const legB = solveIK(hipX - 6 * d * s, hipY, footBX, footBY, 40 * s, 40 * s, -d);

    const wLen = WEAPONS[f.weaponKey].length * s;
    const wBaseX = armF.endX;
    const wBaseY = armF.endY;
    const wTipX = wBaseX + Math.cos(weaponAngle) * wLen;
    const wTipY = wBaseY + Math.sin(weaponAngle) * wLen;

    return {
      hipX, hipY, chestX, chestY, neckX, neckY, headX, headY,
      shoulderFX, shoulderFY, shoulderBX, shoulderBY,
      armF, armB, legF, legB,
      weapon: { baseX: wBaseX, baseY: wBaseY, tipX: wTipX, tipY: wTipY, angle: weaponAngle },
      flipAngle,
    };
  }

  // Vẽ đoạn chi hình thoi mượt (đùi, bắp chân, cánh tay)
  function drawLimb(ctx, ax, ay, bx, by, w1, w2) {
    const dx = bx - ax;
    const dy = by - ay;
    const len = Math.hypot(dx, dy) || 1;
    const nx = -dy / len;
    const ny = dx / len;
    ctx.beginPath();
    ctx.moveTo(ax + nx * w1, ay + ny * w1);
    ctx.lineTo(bx + nx * w2, by + ny * w2);
    ctx.arc(bx, by, w2, Math.atan2(ny, nx), Math.atan2(-ny, -nx), false);
    ctx.lineTo(ax - nx * w1, ay - ny * w1);
    ctx.arc(ax, ay, w1, Math.atan2(-ny, -nx), Math.atan2(ny, nx), false);
    ctx.closePath();
    ctx.fill();
  }

  function drawFighter(ctx, f, stage, alpha = 1) {
    const pose = f.lastPose || computePose(f);
    const s = f.scale;
    const d = f.dir;

    ctx.save();
    ctx.globalAlpha = alpha;

    // Bóng đổ trên mặt đất
    if (alpha === 1) {
      ctx.save();
      ctx.fillStyle = "rgba(0,0,0,0.42)";
      const shadowScale = clamp(1 - (GROUND_Y - f.y) / 260, 0.35, 1);
      ctx.beginPath();
      ctx.ellipse(f.x, GROUND_Y + 4, 42 * s * shadowScale, 8 * shadowScale, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }

    // Áo choàng Quỷ Vương (vẽ sau thân)
    if (f.cape && alpha === 1) {
      const n = f.cape.nodes;
      ctx.save();
      ctx.fillStyle = "#08060a";
      ctx.strokeStyle = f.state === "shadow" ? "#38bdf8" : stage.rim;
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.moveTo(n[0].x, n[0].y);
      for (let i = 1; i < n.length; i++) ctx.lineTo(n[i].x, n[i].y);
      for (let i = n.length - 1; i >= 0; i--) {
        ctx.lineTo(n[i].x + (i * 5.2 + 8) * -d, n[i].y + i * 4.5 + 16);
      }
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      ctx.restore();
    }

    // Dải băng đầu Ninja / Hero
    if (alpha === 1 && f.archetype !== "demon") {
      const n = f.headband.nodes;
      ctx.save();
      ctx.strokeStyle = f.isPlayer ? "#d97706" : "#0b090a";
      ctx.lineWidth = f.isPlayer ? 4 : 5;
      ctx.lineCap = "round";
      ctx.lineJoin = "round";
      ctx.beginPath();
      ctx.moveTo(n[0].x, n[0].y);
      for (let i = 1; i < n.length; i++) ctx.lineTo(n[i].x, n[i].y);
      ctx.stroke();
      ctx.restore();
    }

    // Xoay khi lộn vòng hoặc ngã đất
    if (pose.flipAngle !== 0) {
      ctx.translate(pose.hipX, pose.hipY);
      ctx.rotate(pose.flipAngle);
      ctx.translate(-pose.hipX, -pose.hipY);
    }

    const bodyColor = f.flashTimer > 0 ? "#ffffff" : f.state === "shadow" ? "#0b1929" : "#050505";
    ctx.fillStyle = bodyColor;
    ctx.strokeStyle = f.state === "shadow" ? "#38bdf8" : stage.rim;
    ctx.lineWidth = alpha === 1 ? 1.5 : 0;

    // Chân sau & tay sau
    drawLimb(ctx, pose.hipX, pose.hipY, pose.legB.midX, pose.legB.midY, 10.5 * s, 7.5 * s);
    drawLimb(ctx, pose.legB.midX, pose.legB.midY, pose.legB.endX, pose.legB.endY, 7.5 * s, 5.5 * s);
    drawLimb(ctx, pose.shoulderBX, pose.shoulderBY, pose.armB.midX, pose.armB.midY, 8 * s, 6.2 * s);
    drawLimb(ctx, pose.armB.midX, pose.armB.midY, pose.armB.endX, pose.armB.endY, 6 * s, 5 * s);

    // Thân hình chữ V võ thuật
    drawLimb(ctx, pose.hipX, pose.hipY, pose.chestX, pose.chestY, 13 * s, 16 * s);

    // Giáp vai Samurai / Quỷ
    if (f.archetype === "samurai" || f.archetype === "demon") {
      ctx.beginPath();
      ctx.ellipse(pose.chestX, pose.chestY + 2, 22 * s, 9 * s, 0, 0, Math.PI * 2);
      ctx.fill();
      if (alpha === 1) ctx.stroke();
    }

    // Cổ & Đầu
    drawLimb(ctx, pose.chestX, pose.chestY, pose.headX, pose.headY, 6.5 * s, 5.5 * s);
    ctx.beginPath();
    ctx.arc(pose.headX, pose.headY, 13.5 * s, 0, Math.PI * 2);
    ctx.fill();
    if (alpha === 1) ctx.stroke();

    // Phụ kiện đầu đặc trưng
    if (f.archetype === "ninja") {
      // Nón lá Ninja
      ctx.beginPath();
      ctx.moveTo(pose.headX - 30 * s, pose.headY - 6 * s);
      ctx.lineTo(pose.headX, pose.headY - 26 * s);
      ctx.lineTo(pose.headX + 30 * s, pose.headY - 6 * s);
      ctx.closePath();
      ctx.fill();
      if (alpha === 1) ctx.stroke();
    } else if (f.archetype === "samurai") {
      // Mũ giáp Kabuto + sừng trăng lưỡi liềm
      ctx.beginPath();
      ctx.arc(pose.headX, pose.headY - 3 * s, 16 * s, Math.PI, 0);
      ctx.fill();
      ctx.beginPath();
      ctx.moveTo(pose.headX + 5 * d * s, pose.headY - 14 * s);
      ctx.lineTo(pose.headX + 18 * d * s, pose.headY - 30 * s);
      ctx.lineTo(pose.headX + 1 * d * s, pose.headY - 17 * s);
      ctx.closePath();
      ctx.fill();
    } else if (f.archetype === "demon") {
      // Sừng quỷ cong + mắt đỏ rực
      ctx.beginPath();
      ctx.moveTo(pose.headX - 8 * s, pose.headY - 10 * s);
      ctx.quadraticCurveTo(pose.headX - 24 * s, pose.headY - 36 * s, pose.headX - 6 * s, pose.headY - 40 * s);
      ctx.quadraticCurveTo(pose.headX - 10 * s, pose.headY - 24 * s, pose.headX - 2 * s, pose.headY - 12 * s);
      ctx.fill();
      ctx.beginPath();
      ctx.moveTo(pose.headX + 8 * s, pose.headY - 10 * s);
      ctx.quadraticCurveTo(pose.headX + 24 * s, pose.headY - 36 * s, pose.headX + 6 * s, pose.headY - 40 * s);
      ctx.quadraticCurveTo(pose.headX + 10 * s, pose.headY - 24 * s, pose.headX + 2 * s, pose.headY - 12 * s);
      ctx.fill();
      // Mắt phát sáng
      ctx.fillStyle = "#ff2e4c";
      ctx.beginPath();
      ctx.ellipse(pose.headX + 6 * d * s, pose.headY - 2 * s, 3.6 * s, 1.8 * s, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = bodyColor;
    }

    // Chân trước & tay trước
    drawLimb(ctx, pose.hipX, pose.hipY, pose.legF.midX, pose.legF.midY, 11 * s, 8 * s);
    drawLimb(ctx, pose.legF.midX, pose.legF.midY, pose.legF.endX, pose.legF.endY, 8 * s, 5.8 * s);
    drawLimb(ctx, pose.shoulderFX, pose.shoulderFY, pose.armF.midX, pose.armF.midY, 8.6 * s, 6.6 * s);
    drawLimb(ctx, pose.armF.midX, pose.armF.midY, pose.armF.endX, pose.armF.endY, 6.4 * s, 5.2 * s);

    // Vẽ vũ khí cầm tay
    const wk = f.weaponKey;
    if (wk !== "unarmed") {
      const wp = pose.weapon;
      ctx.save();
      ctx.strokeStyle = f.state === "shadow" ? "#7dd3fc" : "#0a0a0a";
      ctx.lineWidth = wk === "staff" ? 6 : wk === "katana" ? 4.8 : 4;
      ctx.lineCap = "round";
      ctx.beginPath();
      if (wk === "staff") {
        // Côn cầm ở giữa
        const midX = wp.baseX - Math.cos(wp.angle) * 44 * s;
        const midY = wp.baseY - Math.sin(wp.angle) * 44 * s;
        ctx.moveTo(midX, midY);
        ctx.lineTo(wp.tipX, wp.tipY);
      } else {
        ctx.moveTo(wp.baseX, wp.baseY);
        ctx.lineTo(wp.tipX, wp.tipY);
      }
      ctx.stroke();

      // Viền sáng lưỡi thép cực mảnh
      ctx.strokeStyle = f.state === "shadow" ? "#e0f2fe" : "rgba(255,248,220,0.85)";
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.moveTo(wp.baseX, wp.baseY);
      ctx.lineTo(wp.tipX, wp.tipY);
      ctx.stroke();

      // Song đao Sai vẽ thêm thanh ở tay sau
      if (wk === "sai") {
        ctx.strokeStyle = "#0a0a0a";
        ctx.lineWidth = 3.8;
        ctx.beginPath();
        ctx.moveTo(pose.armB.endX, pose.armB.endY);
        ctx.lineTo(pose.armB.endX + Math.cos(wp.angle - 0.3) * 44 * s, pose.armB.endY + Math.sin(wp.angle - 0.3) * 44 * s);
        ctx.stroke();
      }
      ctx.restore();
    }

    ctx.restore();
  }

  // ===================== MODULE 5: HIỆU ỨNG & SÀN ĐẤU =====================
  const canvas = document.getElementById("arena-canvas");
  const ctx = canvas.getContext("2d");
  const audio = new AudioEngine();

  let stageIdx = 0;
  let playerWeapon = "katana";
  let mode = "menu"; // menu | round_intro | fighting | ko_slowmo | match_end
  let roundNum = 1;
  let roundTimer = 99;
  let stateClock = 0;
  let hitStop = 0;
  let slowMoTimer = 0;
  let flashAlpha = 0;
  let shakeMag = 0;
  let camZoom = 1;
  let camFocusX = WORLD_W / 2;
  let lightningAlpha = 0;

  let stats = { hits: 0, crits: 0, maxCombo: 0 };

  let p1 = null;
  let p2 = null;
  const projectiles = [];
  const particles = [];
  const callouts = [];
  const ambient = [];

  // Khởi tạo hạt môi trường (lá rụng / mưa)
  function initAmbient() {
    ambient.length = 0;
    const count = STAGES[stageIdx].weather === "rain" ? 110 : 32;
    for (let i = 0; i < count; i++) {
      ambient.push({
        x: Math.random() * WORLD_W,
        y: Math.random() * WORLD_H,
        len: rand(14, 28),
        spd: STAGES[stageIdx].weather === "rain" ? rand(620, 920) : rand(28, 65),
        phase: Math.random() * Math.PI * 2,
      });
    }
  }

  function spawnImpact(x, y, blocked, crit) {
    // Vòng sóng xung kích
    particles.push({ type: "ring", x, y, r: 8, maxR: crit ? 108 : blocked ? 46 : 64, color: crit ? "#fef08a" : blocked ? "#e2e8f0" : "#fde68a", life: 0.28, maxLife: 0.28 });

    // Tia lửa trắng/vàng
    const sparkCount = crit ? 24 : blocked ? 14 : 12;
    for (let i = 0; i < sparkCount; i++) {
      const a = Math.random() * Math.PI * 2;
      const sp = rand(140, crit ? 520 : 360);
      particles.push({
        type: "spark",
        x, y,
        vx: Math.cos(a) * sp,
        vy: Math.sin(a) * sp,
        color: i % 2 === 0 ? "#ffffff" : "#fde047",
        life: rand(0.18, 0.36),
        maxLife: 0.36,
      });
    }

    // Mực đen / bóng tối bắn ra khi trúng đòn (không phải đỡ)
    if (!blocked) {
      const inkCount = crit ? 18 : 10;
      for (let i = 0; i < inkCount; i++) {
        const a = Math.random() * Math.PI * 2;
        const sp = rand(80, 290);
        particles.push({
          type: "ink",
          x, y,
          vx: Math.cos(a) * sp,
          vy: Math.sin(a) * sp - 90,
          r: rand(3, crit ? 9 : 6),
          life: rand(0.28, 0.56),
          maxLife: 0.56,
        });
      }
    }
  }

  function addCallout(x, y, text, color = "#ffe285", size = 24) {
    callouts.push({ x, y, text, color, size, life: 0.9, maxLife: 0.9 });
  }

  function drawStage(stage, t) {
    // Nền trời gradient kiểu tranh thủy mặc
    const sky = ctx.createLinearGradient(0, 0, 0, GROUND_Y);
    sky.addColorStop(0, stage.skyTop);
    sky.addColorStop(0.56, stage.skyMid);
    sky.addColorStop(1, stage.skyLow);
    ctx.fillStyle = sky;
    ctx.fillRect(0, 0, WORLD_W, GROUND_Y);

    // Mặt trời hoàng hôn / Mặt trăng rằm khổng lồ sau lưng 2 nhân vật
    if (stageIdx === 0) {
      const sg = ctx.createRadialGradient(WORLD_W * 0.5, 310, 12, WORLD_W * 0.5, 310, 220);
      sg.addColorStop(0, "rgba(255, 240, 175, 0.95)");
      sg.addColorStop(0.32, "rgba(251, 146, 60, 0.55)");
      sg.addColorStop(1, "rgba(251, 146, 60, 0)");
      ctx.fillStyle = sg;
      ctx.beginPath();
      ctx.arc(WORLD_W * 0.5, 310, 220, 0, Math.PI * 2);
      ctx.fill();
    } else if (stageIdx === 1) {
      const mg = ctx.createRadialGradient(WORLD_W * 0.5, 240, 10, WORLD_W * 0.5, 240, 210);
      mg.addColorStop(0, "rgba(248, 250, 255, 0.96)");
      mg.addColorStop(0.42, "rgba(186, 230, 253, 0.36)");
      mg.addColorStop(1, "rgba(186, 230, 253, 0)");
      ctx.fillStyle = mg;
      ctx.beginPath();
      ctx.arc(WORLD_W * 0.5, 240, 210, 0, Math.PI * 2);
      ctx.fill();
    }

    // Dãy núi xa mờ parallax
    const pShift = (camFocusX - WORLD_W / 2) * 0.14;
    ctx.fillStyle = stageIdx === 0 ? "rgba(42, 16, 18, 0.55)" : stageIdx === 1 ? "rgba(12, 24, 48, 0.6)" : "rgba(38, 26, 52, 0.55)";
    ctx.beginPath();
    ctx.moveTo(0, GROUND_Y);
    for (let x = -80; x <= WORLD_W + 80; x += 140) {
      ctx.lineTo(x - pShift, GROUND_Y - 190 - Math.sin(x * 0.012 + stageIdx) * 85);
    }
    ctx.lineTo(WORLD_W, GROUND_Y);
    ctx.closePath();
    ctx.fill();

    // Kiến trúc đặc trưng từng võ đường
    ctx.fillStyle = "rgba(8, 6, 8, 0.72)";
    if (stageIdx === 0) {
      // Mái ngói cong + rặng tre đung đưa + đèn lồng
      for (const px of [120, WORLD_W - 120]) {
        const sway = Math.sin(t * 1.4 + px) * 8;
        ctx.fillRect(px - 10, 120, 18, GROUND_Y - 120);
        // Tre phụ
        ctx.strokeStyle = "#160a08";
        ctx.lineWidth = 5;
        ctx.beginPath();
        ctx.moveTo(px + 34, GROUND_Y);
        ctx.quadraticCurveTo(px + 34 + sway, 320, px + 44 + sway * 1.4, 150);
        ctx.stroke();
      }
      // Mái võ đường phía trên hai góc
      ctx.fillStyle = "#120908";
      ctx.beginPath();
      ctx.moveTo(0, 145);
      ctx.quadraticCurveTo(180, 130, 320, 62);
      ctx.lineTo(0, 62);
      ctx.closePath();
      ctx.fill();
      ctx.beginPath();
      ctx.moveTo(WORLD_W, 145);
      ctx.quadraticCurveTo(WORLD_W - 180, 130, WORLD_W - 320, 62);
      ctx.lineTo(WORLD_W, 62);
      ctx.closePath();
      ctx.fill();
      // Đèn lồng đỏ đung đưa
      for (const lx of [220, WORLD_W - 220]) {
        const sw = Math.sin(t * 1.9 + lx) * 8;
        ctx.strokeStyle = "#1a0c08";
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(lx, 118);
        ctx.lineTo(lx + sw, 178);
        ctx.stroke();
        ctx.fillStyle = "#f97316";
        ctx.shadowColor = "#fb923c";
        ctx.shadowBlur = 18;
        ctx.beginPath();
        ctx.ellipse(lx + sw, 194, 14, 19, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.shadowBlur = 0;
      }
    } else if (stageIdx === 1) {
      // Cổng Torii / Sân đình đêm trăng
      ctx.fillStyle = "#090f1d";
      ctx.fillRect(WORLD_W / 2 - 210, 260, 24, GROUND_Y - 260);
      ctx.fillRect(WORLD_W / 2 + 186, 260, 24, GROUND_Y - 260);
      ctx.fillRect(WORLD_W / 2 - 260, 250, 520, 24);
      ctx.fillRect(WORLD_W / 2 - 235, 304, 470, 16);
    } else {
      // Rừng anh đào cổ thụ trong mưa
      ctx.fillStyle = "#120c18";
      for (const tx of [140, WORLD_W - 140]) {
        ctx.fillRect(tx - 18, 220, 36, GROUND_Y - 220);
        ctx.beginPath();
        ctx.arc(tx, 210, 118, 0, Math.PI * 2);
        ctx.arc(tx + (tx < 600 ? 78 : -78), 245, 76, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    // Mặt đất đấu trường
    const gGrad = ctx.createLinearGradient(0, GROUND_Y, 0, WORLD_H);
    gGrad.addColorStop(0, stage.groundTop);
    gGrad.addColorStop(1, stage.groundBot);
    ctx.fillStyle = gGrad;
    ctx.fillRect(0, GROUND_Y, WORLD_W, WORLD_H - GROUND_Y);

    // Đường sáng mảnh chia mặt đất
    ctx.strokeStyle = stage.rim;
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.moveTo(0, GROUND_Y);
    ctx.lineTo(WORLD_W, GROUND_Y);
    ctx.stroke();

    // Sấm chớp nhẹ ở màn mưa anh đào
    if (lightningAlpha > 0) {
      ctx.fillStyle = `rgba(240, 248, 255, ${lightningAlpha})`;
      ctx.fillRect(0, 0, WORLD_W, WORLD_H);
    }
  }

  function drawAmbient(stage, dt) {
    if (stage.weather === "rain") {
      ctx.strokeStyle = "rgba(226, 232, 240, 0.32)";
      ctx.lineWidth = 1.3;
      for (const a of ambient) {
        a.y += a.spd * dt;
        a.x -= a.spd * 0.22 * dt;
        if (a.y > WORLD_H) {
          a.y = -20;
          a.x = Math.random() * (WORLD_W + 220);
        }
        ctx.beginPath();
        ctx.moveTo(a.x, a.y);
        ctx.lineTo(a.x - a.len * 0.22, a.y + a.len);
        ctx.stroke();
      }
      if (Math.random() < 0.004) lightningAlpha = 0.28;
      lightningAlpha = Math.max(0, lightningAlpha - dt * 1.4);
    } else if (stage.weather === "leaves") {
      ctx.fillStyle = "rgba(226, 232, 240, 0.55)";
      for (const a of ambient) {
        a.phase += dt * 1.8;
        a.y += a.spd * dt;
        a.x += Math.sin(a.phase) * 32 * dt;
        if (a.y > GROUND_Y) {
          a.y = -10;
          a.x = Math.random() * WORLD_W;
        }
        ctx.beginPath();
        ctx.ellipse(a.x, a.y, 5, 2.5, a.phase, 0, Math.PI * 2);
        ctx.fill();
      }
    } else {
      // Cánh hoa / bụi hoàng hôn lơ lửng
      ctx.fillStyle = "rgba(255, 214, 153, 0.45)";
      for (const a of ambient) {
        a.phase += dt;
        a.x += Math.cos(a.phase) * 14 * dt;
        a.y += a.spd * 0.3 * dt;
        if (a.y > GROUND_Y) {
          a.y = 40;
          a.x = Math.random() * WORLD_W;
        }
        ctx.beginPath();
        ctx.arc(a.x, a.y, 2.3, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  }

  // ===================== MODULE 6: ĐIỀU KHIỂN, CHIẾN ĐẤU & AI =====================
  const ui = {
    hud: document.getElementById("battle-hud"),
    menu: document.getElementById("menu-overlay"),
    result: document.getElementById("result-overlay"),
    announcer: document.getElementById("announcer"),
    annSub: document.getElementById("announcer-sub"),
    annText: document.getElementById("announcer-text"),
    p1Name: document.getElementById("p1-name"),
    p1Weapon: document.getElementById("p1-weapon-tag"),
    p1Hp: document.getElementById("p1-hp-fill"),
    p1HpDelay: document.getElementById("p1-hp-delay"),
    p1Energy: document.getElementById("p1-energy-fill"),
    p1Shuriken: document.getElementById("p1-shuriken"),
    p1Rounds: document.getElementById("p1-rounds"),
    p2Name: document.getElementById("p2-name"),
    p2Weapon: document.getElementById("p2-weapon-tag"),
    p2Hp: document.getElementById("p2-hp-fill"),
    p2HpDelay: document.getElementById("p2-hp-delay"),
    p2Energy: document.getElementById("p2-energy-fill"),
    p2Shuriken: document.getElementById("p2-shuriken"),
    p2Rounds: document.getElementById("p2-rounds"),
    timer: document.getElementById("timer-box"),
    stageLabel: document.getElementById("stage-label"),
    resKicker: document.getElementById("res-kicker"),
    resTitle: document.getElementById("res-title"),
    resStats: document.getElementById("res-stats"),
    touchHud: document.getElementById("touch-hud"),
    btnPlay: document.getElementById("btn-play"),
    btnRematch: document.getElementById("btn-rematch"),
    btnNext: document.getElementById("btn-next-stage"),
    btnBack: document.getElementById("btn-back-menu"),
    btnMenuSound: document.getElementById("btn-menu-sound"),
    btnHudSound: document.getElementById("btn-hud-sound"),
    btnHudMenu: document.getElementById("btn-hud-menu"),
  };

  const keys = { left: false, right: false, up: false, down: false };
  const pressQueue = { hit: false, kick: false, throw: false, magic: false };

  function showAnnouncer(text, sub = "") {
    ui.annText.textContent = text;
    ui.annSub.textContent = sub;
    ui.announcer.classList.remove("hidden");
    ui.announcer.style.animation = "none";
    void ui.announcer.offsetWidth;
    ui.announcer.style.animation = "";
  }

  function hideAnnouncer() {
    ui.announcer.classList.add("hidden");
  }

  function syncHud() {
    ui.p1Name.textContent = p1.name;
    ui.p1Weapon.textContent = WEAPONS[p1.weaponKey].name;
    ui.p1Hp.style.width = `${clamp((p1.hp / p1.maxHp) * 100, 0, 100)}%`;
    ui.p1HpDelay.style.width = `${clamp((p1.displayHp / p1.maxHp) * 100, 0, 100)}%`;
    ui.p1Energy.style.width = `${clamp(p1.energy, 0, 100)}%`;
    ui.p1Energy.classList.toggle("full", p1.energy >= 100);
    ui.p1Shuriken.classList.toggle("cd", p1.shurikenCd > 0);
    Array.from(ui.p1Rounds.children).forEach((el, i) => el.classList.toggle("won", i < p1.roundsWon));

    ui.p2Name.textContent = p2.name;
    ui.p2Weapon.textContent = WEAPONS[p2.weaponKey].name;
    ui.p2Hp.style.width = `${clamp((p2.hp / p2.maxHp) * 100, 0, 100)}%`;
    ui.p2HpDelay.style.width = `${clamp((p2.displayHp / p2.maxHp) * 100, 0, 100)}%`;
    ui.p2Energy.style.width = `${clamp(p2.energy, 0, 100)}%`;
    ui.p2Energy.classList.toggle("full", p2.energy >= 100);
    ui.p2Shuriken.classList.toggle("cd", p2.shurikenCd > 0);
    Array.from(ui.p2Rounds.children).forEach((el, i) => el.classList.toggle("won", i < p2.roundsWon));

    ui.timer.textContent = String(Math.max(0, Math.ceil(roundTimer))).padStart(2, "0");
    ui.stageLabel.textContent = `MÀN ${stageIdx + 1}`;
  }

  function resetRound(isNewMatch = false) {
    const st = STAGES[stageIdx];
    if (isNewMatch || !p1 || !p2) {
      p1 = createFighter({ id: "p1", name: "CHIẾN BINH", isPlayer: true, archetype: "hero", weapon: playerWeapon, x: 390, dir: 1 });
      p2 = createFighter({ id: "p2", name: st.enemy.name, isPlayer: false, archetype: st.enemy.archetype, weapon: st.enemy.weapon, x: 890, dir: -1, aiLevel: st.enemy.aiLevel });
      roundNum = 1;
      stats = { hits: 0, crits: 0, maxCombo: 0 };
    } else {
      const r1 = p1.roundsWon;
      const r2 = p2.roundsWon;
      p1 = createFighter({ id: "p1", name: "CHIẾN BINH", isPlayer: true, archetype: "hero", weapon: playerWeapon, x: 390, dir: 1 });
      p2 = createFighter({ id: "p2", name: st.enemy.name, isPlayer: false, archetype: st.enemy.archetype, weapon: st.enemy.weapon, x: 890, dir: -1, aiLevel: st.enemy.aiLevel });
      p1.roundsWon = r1;
      p2.roundsWon = r2;
    }

    p1.headband.reset(p1.x, p1.y - 140);
    p2.headband.reset(p2.x, p2.y - 140);
    if (p2.cape) p2.cape.reset(p2.x, p2.y - 125);

    projectiles.length = 0;
    particles.length = 0;
    callouts.length = 0;
    roundTimer = 99;
    slowMoTimer = 0;
    camZoom = 1;
    mode = "round_intro";
    stateClock = 0;
    showAnnouncer(`HIỆP ${roundNum}`, st.name);
    audio.gong(false);
    syncHud();
  }

  function startMatch() {
    audio.init();
    initAmbient();
    ui.menu.classList.add("hidden");
    ui.result.classList.add("hidden");
    ui.hud.classList.remove("hidden");
    ui.touchHud.classList.remove("hidden");
    resetRound(true);
  }

  function startAttack(f, kind) {
    if (!["idle", "walk", "crouch", "jump"].includes(f.state)) {
      if (f.state === "attack" && kind === "light" && f.comboStep < 3) {
        f.comboBuffer = true;
      }
      return;
    }
    f.comboStep = kind === "light" ? 1 : 1;
    f.comboBuffer = false;
    f.attackDef = getAttackDef(f, kind, f.comboStep);
    f.attackHasHit = false;
    f.state = "attack";
    f.stateTime = 0;
    f.vx = f.dir * (kind === "heavy" ? 170 : 120);
    audio.whoosh(kind === "heavy" ? 0.78 : WEAPONS[f.weaponKey].speed);
  }

  function startThrow(f) {
    if (f.shurikenCd > 0 || !["idle", "walk", "jump"].includes(f.state)) return;
    f.shurikenCd = 2.6;
    f.state = "throw";
    f.stateTime = 0;
    audio.shuriken();
    projectiles.push({
      owner: f.id,
      x: f.x + f.dir * 38,
      y: f.y - 118,
      vx: f.dir * 760,
      rot: 0,
      dmg: 10,
      active: true,
    });
  }

  function startShadowMagic(f) {
    if (f.energy < 100 || !["idle", "walk", "jump", "crouch"].includes(f.state)) return;
    f.energy = 0;
    f.state = "shadow";
    f.stateTime = 0;
    f.attackHasHit = false;
    f.vx = f.dir * 960;
    audio.shadowMagic();
    flashAlpha = 0.24;
    addCallout(f.x, f.y - 180, "BÓNG TỐI TRẢM!", "#7dd3fc", 28);
  }

  function applyDamage(attacker, defender, dmg, cx, cy, knockX, knockY, knockdown, forceCrit = false) {
    const oppBackKey = defender.isPlayer
      ? (attacker.x > defender.x ? keys.left : keys.right)
      : defender.aiIntent === "block";

    const canBlock =
      oppBackKey &&
      defender.grounded &&
      ["idle", "walk", "block"].includes(defender.state) &&
      !forceCrit;

    if (canBlock) {
      defender.state = "block";
      defender.stateTime = 0;
      defender.vx = attacker.dir * 165;
      defender.hp = Math.max(1, defender.hp - dmg * 0.2);
      attacker.energy = clamp(attacker.energy + 7, 0, 100);
      defender.energy = clamp(defender.energy + 10, 0, 100);
      audio.clang();
      spawnImpact(cx, cy, true, false);
      shakeMag = Math.max(shakeMag, 4);
      addCallout(defender.x, defender.y - 165, "ĐỠ ĐÒN!", "#e2e8f0", 19);
      return;
    }

    // Kiểm tra đánh trúng đầu (HEAD HIT) & Chí mạng (CRITICAL)
    const pose = defender.lastPose || computePose(defender);
    const headHit = Math.hypot(cx - pose.headX, cy - pose.headY) < 28;
    const isCrit = forceCrit || (headHit && Math.random() < 0.45) || Math.random() < 0.14;
    const finalDmg = dmg * (headHit ? 1.3 : 1) * (isCrit ? 1.45 : 1);

    defender.hp = Math.max(0, defender.hp - finalDmg);
    defender.flashTimer = 0.08;
    attacker.energy = clamp(attacker.energy + 14, 0, 100);
    defender.energy = clamp(defender.energy + 16, 0, 100);

    attacker.comboCount += 1;
    attacker.comboTimer = 1.65;
    if (attacker.isPlayer) {
      stats.hits += 1;
      if (isCrit) stats.crits += 1;
      stats.maxCombo = Math.max(stats.maxCombo, attacker.comboCount);
    }

    hitStop = isCrit ? 0.072 : knockdown ? 0.056 : 0.04;
    shakeMag = Math.max(shakeMag, isCrit ? 13 : knockdown ? 9 : 5);
    if (isCrit) flashAlpha = 0.28;

    audio.hit(knockdown || isCrit, isCrit);
    spawnImpact(cx, cy, false, isCrit);

    if (isCrit) {
      addCallout(cx, cy - 34, "CRITICAL!", "#fde047", 29);
    } else if (headHit) {
      addCallout(cx, cy - 32, "HEAD HIT!", "#fb923c", 23);
    } else if (attacker.comboCount >= 4) {
      addCallout(attacker.x, attacker.y - 185, "BRUTAL!", "#f97316", 26);
    } else if (attacker.comboCount === 3) {
      addCallout(attacker.x, attacker.y - 178, "GREAT!", "#fde047", 23);
    } else if (attacker.comboCount === 2) {
      addCallout(attacker.x, attacker.y - 172, "GOOD!", "#fef08a", 21);
    }

    if (defender.hp <= 0) {
      // K.O. SLOW-MOTION!
      defender.state = "knockdown";
      defender.stateTime = 0;
      defender.vx = attacker.dir * Math.max(360, knockX);
      defender.vy = Math.min(-340, knockY);
      defender.grounded = false;
      defender.kdRot = 0;
      triggerKO(attacker, defender);
      return;
    }

    if (knockdown || isCrit) {
      defender.state = "knockdown";
      defender.stateTime = 0;
      defender.vx = attacker.dir * knockX;
      defender.vy = Math.min(-260, knockY);
      defender.grounded = false;
      defender.kdRot = 0;
    } else {
      defender.state = "hitstun";
      defender.stateTime = 0;
      defender.vx = attacker.dir * knockX * 0.72;
    }
  }

  function triggerKO(winner, loser) {
    mode = "ko_slowmo";
    slowMoTimer = 1.5;
    stateClock = 0;
    winner.roundsWon += 1;
    audio.gong(true);
    const perfect = winner.hp >= winner.maxHp;
    showAnnouncer("K.O.!", perfect ? "PERFECT!" : `${winner.name} THẮNG HIỆP!`);
    syncHud();
  }

  function endMatch() {
    mode = "match_end";
    const playerWon = p1.roundsWon >= 2;
    ui.resKicker.textContent = playerWon ? "CHIẾN THẮNG XỨNG ĐÁNG" : "HÃY LUYỆN TẬP THÊM";
    ui.resTitle.textContent = playerWon ? "VICTORY!" : "DEFEAT";
    ui.resStats.innerHTML = `
      <div class="stat-box"><span>TRÚNG ĐÒN</span><strong>${stats.hits}</strong></div>
      <div class="stat-box"><span>CHÍ MẠNG</span><strong>${stats.crits}</strong></div>
      <div class="stat-box"><span>COMBO MAX</span><strong>${stats.maxCombo}</strong></div>
    `;
    ui.btnNext.classList.toggle("hidden", !playerWon || stageIdx >= STAGES.length - 1);
    ui.result.classList.remove("hidden");
  }

  function updateFighterInput(f, dt) {
    if (!f.isPlayer) return updateAI(f, p1, dt);

    const foe = p2;
    const facingDir = foe.x >= f.x ? 1 : -1;
    if (["idle", "walk", "crouch", "block"].includes(f.state)) f.dir = facingDir;

    if (pressQueue.magic) {
      pressQueue.magic = false;
      startShadowMagic(f);
    }
    if (pressQueue.throw) {
      pressQueue.throw = false;
      startThrow(f);
    }
    if (pressQueue.hit) {
      pressQueue.hit = false;
      startAttack(f, "light");
    }
    if (pressQueue.kick) {
      pressQueue.kick = false;
      startAttack(f, "heavy");
    }

    if (["idle", "walk", "crouch", "block"].includes(f.state)) {
      const moveX = (keys.right ? 1 : 0) - (keys.left ? 1 : 0);
      if (keys.up && f.grounded) {
        f.vy = -660;
        f.grounded = false;
        if (moveX !== 0) {
          f.state = "flip";
          f.flipDir = moveX;
          f.vx = moveX * 360;
        } else {
          f.state = "jump";
          f.vx = 0;
        }
        f.stateTime = 0;
        audio.whoosh(1.2);
      } else if (keys.down && moveX !== 0) {
        f.state = "roll";
        f.stateTime = 0;
        f.rollDir = moveX;
        f.vx = moveX * 480;
        audio.whoosh(1.1);
      } else if (keys.down) {
        f.state = "crouch";
        f.vx = 0;
      } else if (moveX !== 0) {
        f.state = "walk";
        const speed = moveX === f.dir ? 265 : 210;
        f.vx = moveX * speed;
      } else {
        f.state = "idle";
        f.vx = 0;
      }
    }
  }

  function updateAI(ai, target, dt) {
    const dist = Math.abs(target.x - ai.x);
    const ideal = WEAPONS[ai.weaponKey].range * 0.84;
    if (["idle", "walk", "crouch", "block"].includes(ai.state)) {
      ai.dir = target.x >= ai.x ? 1 : -1;
    }

    ai.aiThink -= dt;
    if (ai.aiThink <= 0) {
      ai.aiThink = rand(0.14, 0.36 - ai.aiLevel * 0.14);
      const r = Math.random();

      // Né phi tiêu
      const incoming = projectiles.find((pr) => pr.owner === "p1" && Math.abs(pr.x - ai.x) < 230);
      if (incoming && Math.random() < ai.aiLevel) {
        ai.state = "roll";
        ai.stateTime = 0;
        ai.vx = -ai.dir * 420;
        return;
      }

      if (ai.energy >= 100 && dist < 340 && r < 0.65) {
        startShadowMagic(ai);
        return;
      }

      if (target.state === "attack" && dist < ideal + 45 && r < ai.aiLevel * 0.72) {
        ai.aiIntent = "block";
      } else if (dist > ideal + 180 && ai.shurikenCd <= 0 && r < 0.35) {
        startThrow(ai);
        return;
      } else if (dist > ideal) {
        ai.aiIntent = r < 0.16 ? "flip_in" : "approach";
      } else if (dist < ideal - 40 && r < 0.25) {
        ai.aiIntent = "retreat";
      } else {
        ai.aiIntent = r < 0.56 ? "attack_light" : r < 0.84 ? "attack_heavy" : "block";
      }
    }

    if (!["idle", "walk", "block"].includes(ai.state)) return;

    if (ai.aiIntent === "flip_in" && ai.grounded) {
      ai.state = "flip";
      ai.flipDir = ai.dir;
      ai.vy = -620;
      ai.vx = ai.dir * 350;
      ai.grounded = false;
      ai.stateTime = 0;
      ai.aiIntent = "approach";
    } else if (ai.aiIntent === "attack_light") {
      startAttack(ai, "light");
      ai.aiIntent = "approach";
    } else if (ai.aiIntent === "attack_heavy") {
      startAttack(ai, "heavy");
      ai.aiIntent = "approach";
    } else if (ai.aiIntent === "block") {
      ai.state = "idle";
      ai.vx = 0;
    } else if (ai.aiIntent === "approach") {
      ai.state = "walk";
      ai.vx = ai.dir * (200 + ai.aiLevel * 65);
    } else {
      ai.state = "walk";
      ai.vx = -ai.dir * 180;
    }
  }

  function updateFighter(f, opp, dt) {
    f.stateTime += dt;
    f.animPhase += dt;
    if (f.shurikenCd > 0) f.shurikenCd = Math.max(0, f.shurikenCd - dt);
    if (f.flashTimer > 0) f.flashTimer -= dt;
    if (f.comboTimer > 0) {
      f.comboTimer -= dt;
      if (f.comboTimer <= 0) f.comboCount = 0;
    }

    // Hồi máu trễ trên thanh UI
    f.displayHp = lerp(f.displayHp, f.hp, Math.min(1, dt * 4.5));

    // Vật lý nhảy / trọng lực
    if (!f.grounded) {
      f.vy += 1720 * dt;
      f.y += f.vy * dt;
      if (f.y >= GROUND_Y) {
        f.y = GROUND_Y;
        f.vy = 0;
        f.grounded = true;
        if (f.state === "jump" || f.state === "flip") {
          f.state = "idle";
          f.vx = 0;
        } else if (f.state === "knockdown") {
          f.vx *= 0.45;
          shakeMag = Math.max(shakeMag, 4.5);
        }
      }
    }

    f.x += f.vx * dt;
    if (["hitstun", "block", "attack", "throw"].includes(f.state)) {
      f.vx *= Math.pow(0.03, dt);
    } else if (f.state === "knockdown" && f.grounded) {
      f.vx *= Math.pow(0.08, dt);
    }

    // Giới hạn sàn đấu & đẩy nhau không xuyên người
    f.x = clamp(f.x, ARENA_LEFT, ARENA_RIGHT);
    const minSep = 48;
    const dx = opp.x - f.x;
    if (Math.abs(dx) < minSep && Math.abs(opp.y - f.y) < 90 && f.state !== "roll" && f.state !== "shadow") {
      const push = (minSep - Math.abs(dx)) * 0.5 * (dx >= 0 ? -1 : 1);
      f.x = clamp(f.x + push, ARENA_LEFT, ARENA_RIGHT);
    }

    // Chuyển trạng thái theo thời gian
    if (f.state === "attack" && f.attackDef) {
      if (f.stateTime >= f.attackDef.dur) {
        if (f.comboBuffer && f.comboStep < 3) {
          f.comboStep += 1;
          f.comboBuffer = false;
          f.attackDef = getAttackDef(f, "light", f.comboStep);
          f.attackHasHit = false;
          f.stateTime = 0;
          f.vx = f.dir * 160;
          audio.whoosh(WEAPONS[f.weaponKey].speed * 1.1);
        } else {
          f.state = "idle";
          f.attackDef = null;
        }
      }
    } else if (f.state === "throw" && f.stateTime >= 0.28) {
      f.state = "idle";
    } else if (f.state === "roll" && f.stateTime >= 0.38) {
      f.state = "idle";
      f.vx = 0;
    } else if (f.state === "block" && f.stateTime >= 0.24) {
      f.state = "idle";
    } else if (f.state === "hitstun" && f.stateTime >= 0.28) {
      f.state = "idle";
    } else if (f.state === "shadow") {
      f.afterimages.push({ x: f.x, y: f.y, pose: computePose(f), life: 0.2 });
      if (f.stateTime >= 0.38) {
        f.state = "idle";
        f.vx = 0;
      }
    } else if (f.state === "knockdown") {
      f.kdRot = lerp(f.kdRot, -Math.PI * 0.48 * f.dir, Math.min(1, dt * 10));
      if (f.hp > 0 && f.grounded && f.stateTime >= 0.72) {
        f.state = "getup";
        f.stateTime = 0;
      }
    } else if (f.state === "getup" && f.stateTime >= 0.45) {
      f.state = "idle";
    }

    // Dựng khung xương hiện tại
    f.lastPose = computePose(f);

    // Cập nhật vải Verlet
    const wind = -f.vx * 0.85 + Math.sin(f.animPhase * 2.5) * 45 + (STAGES[stageIdx].weather === "rain" ? -120 : 0);
    f.headband.update(f.lastPose.headX - f.dir * 10, f.lastPose.headY - 4, wind, dt);
    if (f.cape) {
      f.cape.update(f.lastPose.chestX - f.dir * 12, f.lastPose.chestY + 2, wind * 1.4, dt);
    }

    // Vệt chém (weapon slash trail)
    if (f.state === "attack" && f.attackDef && f.stateTime >= f.attackDef.activeStart * 0.8 && f.stateTime <= f.attackDef.activeEnd * 1.15) {
      const tip = f.attackDef.strike === "kick"
        ? { x: f.lastPose.legF.endX, y: f.lastPose.legF.endY }
        : { x: f.lastPose.weapon.tipX, y: f.lastPose.weapon.tipY };
      f.slashTrail.push({ x: tip.x, y: tip.y, life: 0.16 });
    } else if (f.state === "shadow") {
      f.slashTrail.push({ x: f.lastPose.weapon.tipX, y: f.lastPose.weapon.tipY, life: 0.22 });
    }
    for (let i = f.slashTrail.length - 1; i >= 0; i--) {
      f.slashTrail[i].life -= dt;
      if (f.slashTrail[i].life <= 0) f.slashTrail.splice(i, 1);
    }
    for (let i = f.afterimages.length - 1; i >= 0; i--) {
      f.afterimages[i].life -= dt;
      if (f.afterimages[i].life <= 0) f.afterimages.splice(i, 1);
    }

    // Kiểm tra hitbox thực tế của đầu vũ khí / bàn chân / nắm đấm!
    if (mode === "fighting" && !f.attackHasHit && opp.state !== "roll" && opp.state !== "knockdown") {
      if (f.state === "attack" && f.attackDef && f.stateTime >= f.attackDef.activeStart && f.stateTime <= f.attackDef.activeEnd) {
        let ax, ay, bx, by;
        if (f.attackDef.strike === "kick") {
          ax = f.lastPose.legF.midX;
          ay = f.lastPose.legF.midY;
          bx = f.lastPose.legF.endX;
          by = f.lastPose.legF.endY;
        } else if (f.attackDef.strike === "fist") {
          ax = f.lastPose.armF.midX;
          ay = f.lastPose.armF.midY;
          bx = f.lastPose.armF.endX;
          by = f.lastPose.armF.endY;
        } else {
          ax = f.lastPose.weapon.baseX;
          ay = f.lastPose.weapon.baseY;
          bx = f.lastPose.weapon.tipX;
          by = f.lastPose.weapon.tipY;
        }

        const op = opp.lastPose || computePose(opp);
        const targets = [
          { x: op.headX, y: op.headY, r: 22 },
          { x: op.chestX, y: op.chestY, r: 28 },
          { x: op.hipX, y: op.hipY, r: 26 },
        ];
        for (const tg of targets) {
          const hit = pointToSegDist(tg.x, tg.y, ax, ay, bx, by);
          if (hit.dist <= tg.r) {
            f.attackHasHit = true;
            applyDamage(f, opp, f.attackDef.dmg, hit.cx, hit.cy, f.attackDef.knockX, f.attackDef.knockY, f.attackDef.knockdown);
            break;
          }
        }
      } else if (f.state === "shadow") {
        const hitDist = Math.abs(f.x - opp.x);
        if (hitDist < 105 && Math.abs(f.y - opp.y) < 90) {
          f.attackHasHit = true;
          applyDamage(f, opp, 24, opp.x, opp.y - 105, 420, -300, true, true);
        }
      }
    }
  }

  function updateProjectiles(dt) {
    for (let i = projectiles.length - 1; i >= 0; i--) {
      const pr = projectiles[i];
      pr.x += pr.vx * dt;
      pr.rot += dt * 24;
      if (pr.x < -40 || pr.x > WORLD_W + 40) {
        projectiles.splice(i, 1);
        continue;
      }
      const attacker = pr.owner === "p1" ? p1 : p2;
      const defender = pr.owner === "p1" ? p2 : p1;
      if (defender.state === "crouch" || defender.state === "roll") continue;
      if (Math.hypot(pr.x - defender.x, pr.y - (defender.y - 108)) < 38) {
        applyDamage(attacker, defender, pr.dmg, pr.x, pr.y, 180, -80, false);
        projectiles.splice(i, 1);
      }
    }
  }

  function updateParticles(dt) {
    for (let i = particles.length - 1; i >= 0; i--) {
      const p = particles[i];
      p.life -= dt;
      if (p.life <= 0) {
        particles.splice(i, 1);
        continue;
      }
      if (p.type === "ring") {
        p.r = lerp(8, p.maxR, 1 - p.life / p.maxLife);
      } else {
        p.x += p.vx * dt;
        p.y += p.vy * dt;
        if (p.type === "ink") p.vy += 680 * dt;
      }
    }

    for (let i = callouts.length - 1; i >= 0; i--) {
      const c = callouts[i];
      c.life -= dt;
      c.y -= 36 * dt;
      if (c.life <= 0) callouts.splice(i, 1);
    }
  }

  function drawSlashTrail(f) {
    if (f.slashTrail.length < 2) return;
    const color = f.state === "shadow" ? "rgba(125, 211, 252, 0.9)" : WEAPONS[f.weaponKey].trailColor;
    ctx.save();
    for (let i = 1; i < f.slashTrail.length; i++) {
      const a = f.slashTrail[i - 1];
      const b = f.slashTrail[i];
      const alpha = clamp(b.life / 0.16, 0, 1);
      ctx.strokeStyle = color;
      ctx.globalAlpha = alpha * 0.85;
      ctx.lineWidth = 2 + (i / f.slashTrail.length) * 18;
      ctx.lineCap = "round";
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
      ctx.stroke();
    }
    ctx.restore();
  }

  // ===================== RESIZE & VÒNG LẶP CHÍNH =====================
  function resize() {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.floor(window.innerWidth * dpr);
    canvas.height = Math.floor(window.innerHeight * dpr);
    canvas.style.width = `${window.innerWidth}px`;
    canvas.style.height = `${window.innerHeight}px`;
  }

  // Khởi tạo cặp nhân vật nền cho Menu
  function setupMenuDemo() {
    const st = STAGES[stageIdx];
    p1 = createFighter({ id: "p1", name: "CHIẾN BINH", isPlayer: true, archetype: "hero", weapon: playerWeapon, x: 430, dir: 1 });
    p2 = createFighter({ id: "p2", name: st.enemy.name, isPlayer: false, archetype: st.enemy.archetype, weapon: st.enemy.weapon, x: 850, dir: -1 });
    p1.headband.reset(p1.x, p1.y - 140);
    p2.headband.reset(p2.x, p2.y - 140);
    if (p2.cape) p2.cape.reset(p2.x, p2.y - 125);
    initAmbient();
  }

  window.addEventListener("resize", resize);
  window.addEventListener("keydown", (e) => {
    if (["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Space"].includes(e.code)) e.preventDefault();
    if (e.code === "KeyA" || e.code === "ArrowLeft") keys.left = true;
    if (e.code === "KeyD" || e.code === "ArrowRight") keys.right = true;
    if (e.code === "KeyW" || e.code === "ArrowUp") keys.up = true;
    if (e.code === "KeyS" || e.code === "ArrowDown") keys.down = true;
    if (e.repeat) return;

    if (e.code === "KeyJ") pressQueue.hit = true;
    if (e.code === "KeyK") pressQueue.kick = true;
    if (e.code === "KeyL") pressQueue.throw = true;
    if (e.code === "KeyI" || e.code === "Space") pressQueue.magic = true;
    if (e.code === "KeyM") updateSoundUI(audio.toggle());
    if (e.code === "Escape" && mode !== "menu") returnToMenu();
  });

  window.addEventListener("keyup", (e) => {
    if (e.code === "KeyA" || e.code === "ArrowLeft") keys.left = false;
    if (e.code === "KeyD" || e.code === "ArrowRight") keys.right = false;
    if (e.code === "KeyW" || e.code === "ArrowUp") keys.up = false;
    if (e.code === "KeyS" || e.code === "ArrowDown") keys.down = false;
  });

  document.querySelectorAll(".t-btn").forEach((btn) => {
    const act = btn.dataset.act;
    btn.addEventListener("pointerdown", (e) => {
      e.preventDefault();
      audio.init();
      if (["left", "right", "up", "down"].includes(act)) keys[act] = true;
      else pressQueue[act] = true;
    });
    const off = () => {
      if (["left", "right", "up", "down"].includes(act)) keys[act] = false;
    };
    btn.addEventListener("pointerup", off);
    btn.addEventListener("pointercancel", off);
    btn.addEventListener("pointerleave", off);
  });

  function updateSoundUI(on) {
    ui.btnMenuSound.textContent = on ? "🔊 Âm thanh" : "🔇 Tắt âm";
    ui.btnHudSound.textContent = on ? "🔊" : "🔇";
  }

  function returnToMenu() {
    mode = "menu";
    ui.hud.classList.add("hidden");
    ui.result.classList.add("hidden");
    ui.touchHud.classList.add("hidden");
    hideAnnouncer();
    ui.menu.classList.remove("hidden");
    setupMenuDemo();
  }

  document.querySelectorAll("#weapon-picker .chip").forEach((btn) => {
    btn.addEventListener("click", () => {
      document.querySelectorAll("#weapon-picker .chip").forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
      playerWeapon = btn.dataset.weapon;
      if (mode === "menu") setupMenuDemo();
    });
  });

  document.querySelectorAll("#stage-picker .stage-chip").forEach((btn) => {
    btn.addEventListener("click", () => {
      document.querySelectorAll("#stage-picker .stage-chip").forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
      stageIdx = Number(btn.dataset.stage) || 0;
      if (mode === "menu") setupMenuDemo();
    });
  });

  ui.btnPlay.addEventListener("click", startMatch);
  ui.btnRematch.addEventListener("click", startMatch);
  ui.btnNext.addEventListener("click", () => {
    stageIdx = Math.min(STAGES.length - 1, stageIdx + 1);
    startMatch();
  });
  ui.btnBack.addEventListener("click", returnToMenu);
  ui.btnHudMenu.addEventListener("click", returnToMenu);
  ui.btnMenuSound.addEventListener("click", () => {
    audio.init();
    updateSoundUI(audio.toggle());
  });
  ui.btnHudSound.addEventListener("click", () => {
    audio.init();
    updateSoundUI(audio.toggle());
  });

  // Vòng lặp chính
  resize();
  setupMenuDemo();

  let lastTime = performance.now();
  let worldClock = 0;

  function loop(now) {
    requestAnimationFrame(loop);
    const rawDt = Math.min((now - lastTime) / 1000, 0.05);
    lastTime = now;
    worldClock += rawDt;

    if (hitStop > 0) {
      hitStop -= rawDt;
      render();
      return;
    }

    const dt = mode === "ko_slowmo" ? rawDt * 0.25 : rawDt;
    const stage = STAGES[stageIdx];

    if (mode === "round_intro") {
      stateClock += rawDt;
      if (stateClock > 1.2 && stateClock < 1.35) showAnnouncer("FIGHT!", "");
      if (stateClock > 1.9) {
        hideAnnouncer();
        mode = "fighting";
      }
    } else if (mode === "fighting") {
      roundTimer -= dt;
      if (roundTimer <= 0) {
        roundTimer = 0;
        const winner = p1.hp >= p2.hp ? p1 : p2;
        triggerKO(winner, winner === p1 ? p2 : p1);
      }
      // Tiếng tim đập khi máu dưới 20%
      if (p1.hp < p1.maxHp * 0.2 && p1.hp > 0) {
        audio.heartbeatTimer -= rawDt;
        if (audio.heartbeatTimer <= 0) {
          audio.heartbeat();
          audio.heartbeatTimer = 0.85;
        }
      }
      updateFighterInput(p1, dt);
      updateFighterInput(p2, dt);
    } else if (mode === "ko_slowmo") {
      slowMoTimer -= rawDt;
      if (slowMoTimer <= 0) {
        if (p1.roundsWon >= 2 || p2.roundsWon >= 2) {
          endMatch();
        } else {
          roundNum += 1;
          resetRound(false);
        }
      }
    }

    updateFighter(p1, p2, dt);
    updateFighter(p2, p1, dt);
    updateProjectiles(dt);
    updateParticles(dt);

    // Camera tracking & zoom
    const mid = (p1.x + p2.x) * 0.5;
    camFocusX = lerp(camFocusX, clamp(mid, WORLD_W * 0.34, WORLD_W * 0.66), Math.min(1, rawDt * 6));
    const sep = Math.abs(p1.x - p2.x);
    const targetZoom = mode === "ko_slowmo" ? 1.24 : clamp(1.18 - sep / 1900, 1.0, 1.14);
    camZoom = lerp(camZoom, targetZoom, Math.min(1, rawDt * 4.5));
    shakeMag = Math.max(0, shakeMag - rawDt * 28);
    flashAlpha = Math.max(0, flashAlpha - rawDt * 1.9);

    if (mode !== "menu") syncHud();
    render(stage, dt);
  }

  function render(stage = STAGES[stageIdx], dt = 0.016) {
    const cw = canvas.width;
    const ch = canvas.height;
    const scaleX = cw / WORLD_W;
    const scaleY = ch / WORLD_H;
    const scale = Math.max(scaleX, scaleY);

    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, cw, ch);

    const sx = (Math.random() - 0.5) * 2 * shakeMag;
    const sy = (Math.random() - 0.5) * 2 * shakeMag;
    ctx.translate(cw / 2 + sx * scale, ch / 2 + sy * scale);
    ctx.scale(scale * camZoom, scale * camZoom);
    ctx.translate(-camFocusX, -WORLD_H / 2 - (camZoom - 1) * 90);

    drawStage(stage, worldClock);

    // Phản chiếu bóng đen dưới vũng nước mưa (Sàn 3: Rừng anh đào!)
    if (stage.weather === "rain") {
      ctx.save();
      ctx.translate(0, GROUND_Y * 2 + 4);
      ctx.scale(1, -0.52);
      drawFighter(ctx, p1, stage, 0.22);
      drawFighter(ctx, p2, stage, 0.22);
      ctx.restore();
    }

    // Dư ảnh tuyệt chiêu
    for (const f of [p1, p2]) {
      for (const ai of f.afterimages) {
        const tmp = { ...f, x: ai.x, y: ai.y, lastPose: ai.pose };
        drawFighter(ctx, tmp, stage, ai.life * 2.2);
      }
    }

    drawSlashTrail(p1);
    drawSlashTrail(p2);

    drawFighter(ctx, p2, stage, 1);
    drawFighter(ctx, p1, stage, 1);

    // Phi tiêu
    for (const pr of projectiles) {
      ctx.save();
      ctx.translate(pr.x, pr.y);
      ctx.rotate(pr.rot);
      ctx.fillStyle = "#050505";
      ctx.strokeStyle = "#fde68a";
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      for (let i = 0; i < 4; i++) {
        const a = (i / 4) * Math.PI * 2;
        ctx.lineTo(Math.cos(a) * 14, Math.sin(a) * 14);
        ctx.lineTo(Math.cos(a + Math.PI / 4) * 4.5, Math.sin(a + Math.PI / 4) * 4.5);
      }
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      ctx.restore();
    }

    // Hạt hiệu ứng (impact ring, sparks, shadow ink)
    for (const p of particles) {
      const a = clamp(p.life / p.maxLife, 0, 1);
      ctx.globalAlpha = a;
      if (p.type === "ring") {
        ctx.strokeStyle = p.color;
        ctx.lineWidth = 3.5 * a;
        ctx.beginPath();
        ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2);
        ctx.stroke();
      } else if (p.type === "spark") {
        ctx.strokeStyle = p.color;
        ctx.lineWidth = 2.4;
        ctx.beginPath();
        ctx.moveTo(p.x, p.y);
        ctx.lineTo(p.x - p.vx * 0.03, p.y - p.vy * 0.03);
        ctx.stroke();
      } else {
        ctx.fillStyle = "#050505";
        ctx.beginPath();
        ctx.arc(p.x, p.y, p.r * a, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    ctx.globalAlpha = 1;

    drawAmbient(stage, dt);

    // Chữ callout (GOOD!, GREAT!, BRUTAL!, CRITICAL!, HEAD HIT!)
    for (const c of callouts) {
      const a = clamp(c.life / c.maxLife, 0, 1);
      ctx.save();
      ctx.globalAlpha = a;
      ctx.font = `900 ${c.size}px Georgia, serif`;
      ctx.textAlign = "center";
      ctx.fillStyle = "#000000";
      ctx.fillText(c.text, c.x + 2, c.y + 2);
      ctx.fillStyle = c.color;
      ctx.fillText(c.text, c.x, c.y);
      ctx.restore();
    }

    // Flash sáng khi dính Critical / Shadow Magic
    if (flashAlpha > 0) {
      ctx.fillStyle = `rgba(255, 252, 232, ${flashAlpha})`;
      ctx.fillRect(-300, -300, WORLD_W + 600, WORLD_H + 600);
    }

    ctx.restore();
  }

  requestAnimationFrame(loop);
})();
