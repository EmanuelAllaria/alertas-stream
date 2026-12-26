(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.AudioDetect = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  function dbFromAmp(amp) {
    return amp > 0 ? 20 * Math.log10(amp) : -120;
  }

  function median(values) {
    if (!values.length) return -120;
    const sorted = [...values].sort((a, b) => a - b);
    return sorted[Math.floor(sorted.length / 2)];
  }

  function binHz(bin, sampleRate, fftSize) {
    return (bin * sampleRate) / fftSize;
  }

  function hzBin(hz, sampleRate, fftSize) {
    return Math.round((hz * fftSize) / sampleRate);
  }

  function peakAround(freqDb, bin, radius) {
    let best = -120;
    const from = Math.max(1, bin - radius);
    const to = Math.min(freqDb.length - 2, bin + radius);
    for (let i = from; i <= to; i++) best = Math.max(best, freqDb[i]);
    return best;
  }

  function interpolateHz(freqDb, bin, sampleRate, fftSize) {
    const alpha = freqDb[bin - 1];
    const beta = freqDb[bin];
    const gamma = freqDb[bin + 1];
    const denom = alpha - 2 * beta + gamma;
    const offset = denom === 0 ? 0 : (0.5 * (alpha - gamma)) / denom;
    return binHz(bin + offset, sampleRate, fftSize);
  }

  function narrowWidthBins(freqDb, bin) {
    const limit = freqDb[bin] - 6;
    let width = 1;
    for (let i = bin - 1; i > 1 && freqDb[i] >= limit; i--) width++;
    for (let i = bin + 1; i < freqDb.length - 1 && freqDb[i] >= limit; i++) width++;
    return width;
  }

  function looksMusical(freqDb, bin, peakDb, sampleRate, fftSize) {
    for (const div of [2, 3, 4, 5]) {
      const fundBin = Math.round(bin / div);
      if (fundBin < 2) continue;
      const fundDb = peakAround(freqDb, fundBin, 1);
      if (fundDb > peakDb - 10) return true;
    }
    const h2 = peakAround(freqDb, bin * 2, 2);
    const h3 = peakAround(freqDb, bin * 3, 2);
    return h2 > peakDb - 16 && h3 > peakDb - 22;
  }

  function describePeak(freqDb, bin, floor, sampleRate, fftSize) {
    const db = freqDb[bin];
    return {
      bin,
      db,
      hz: interpolateHz(freqDb, bin, sampleRate, fftSize),
      prominence: db - floor,
      width: narrowWidthBins(freqDb, bin),
      musical: looksMusical(freqDb, bin, db, sampleRate, fftSize),
    };
  }

  function findTone(freqDb, sampleRate, fftSize, minHz, maxHz) {
    const minBin = Math.max(2, hzBin(minHz, sampleRate, fftSize));
    const maxBin = Math.min(freqDb.length - 3, hzBin(maxHz, sampleRate, fftSize));
    const band = [];
    for (let i = minBin; i <= maxBin; i++) band.push(freqDb[i]);
    const floor = median(band);

    let loudest = null;
    let narrow = null;
    for (let i = minBin; i <= maxBin; i++) {
      if (freqDb[i] < freqDb[i - 1] || freqDb[i] < freqDb[i + 1]) continue;
      const peak = describePeak(freqDb, i, floor, sampleRate, fftSize);
      if (!loudest || peak.db > loudest.db) loudest = peak;
      const narrowEnough = peak.width <= 9 && peak.prominence >= 16 && !peak.musical && peak.db >= -45;
      if (narrowEnough && (!narrow || peak.prominence > narrow.prominence)) narrow = peak;
    }
    return narrow || loudest;
  }

  function rmsDb(timeDomain) {
    let sum = 0;
    for (let i = 0; i < timeDomain.length; i++) sum += timeDomain[i] * timeDomain[i];
    return dbFromAmp(Math.sqrt(sum / timeDomain.length));
  }

  function peakDb(timeDomain) {
    let peak = 0;
    for (let i = 0; i < timeDomain.length; i++) peak = Math.max(peak, Math.abs(timeDomain[i]));
    return dbFromAmp(peak);
  }

  function clippedRatio(timeDomain, threshold) {
    let hits = 0;
    for (let i = 0; i < timeDomain.length; i++) {
      if (Math.abs(timeDomain[i]) >= threshold) hits++;
    }
    return hits / timeDomain.length;
  }

  function createDetector(settings = {}) {
    let cfg = normalize(settings);
    const state = {
      feedback: null,
      clipSince: 0,
      lowSince: 0,
      humSince: 0,
      humHz: 0,
      quietSince: 0,
    };

    function normalize(next) {
      return {
        feedback: {
          enabled: next.feedback?.enabled !== false,
          minHz: next.feedback?.minHz ?? 180,
          maxHz: next.feedback?.maxHz ?? 8000,
          prominenceDb: next.feedback?.prominenceDb ?? 18,
          holdMs: next.feedback?.holdMs ?? 450,
          growthDb: next.feedback?.growthDb ?? 0,
          maxWidthBins: next.feedback?.maxWidthBins ?? 9,
          minDb: next.feedback?.minDb ?? -42,
        },
        clip: {
          enabled: next.clip?.enabled !== false,
          threshold: next.clip?.threshold ?? 0.98,
          ratio: next.clip?.ratio ?? 0.002,
          holdMs: next.clip?.holdMs ?? 250,
        },
        low: {
          enabled: next.low?.enabled !== false,
          floorDb: next.low?.floorDb ?? -50,
          thresholdDb: next.low?.thresholdDb ?? -28,
          holdMs: (next.low?.durationSec ?? 8) * 1000,
        },
        hum: {
          enabled: next.hum?.enabled !== false,
          prominenceDb: next.hum?.prominenceDb ?? 12,
          holdMs: (next.hum?.durationSec ?? 3) * 1000,
        },
      };
    }

    function process({ timeDomain, freqDb, sampleRate, fftSize, now }) {
      const levelDb = rmsDb(timeDomain);
      const topDb = peakDb(timeDomain);
      const result = {
        levelDb,
        peakDb: topDb,
        feedback: null,
        clip: false,
        low: false,
        hum: null,
      };

      if (cfg.clip.enabled) {
        const hot = clippedRatio(timeDomain, cfg.clip.threshold) >= cfg.clip.ratio || topDb >= -0.3;
        if (hot) {
          if (!state.clipSince) state.clipSince = now;
          result.clip = now - state.clipSince >= cfg.clip.holdMs;
        } else {
          state.clipSince = 0;
        }
      }

      if (cfg.low.enabled) {
        const quiet = levelDb <= cfg.low.floorDb;
        const low = levelDb > cfg.low.floorDb && levelDb < cfg.low.thresholdDb;
        if (quiet) {
          if (!state.quietSince) state.quietSince = now;
        } else {
          state.quietSince = 0;
        }
        if (low) {
          if (!state.lowSince) state.lowSince = now;
          result.low = now - state.lowSince >= cfg.low.holdMs;
        } else {
          state.lowSince = 0;
        }
      }

      if (cfg.hum.enabled) {
        const floor = median(Array.from(freqDb.slice(hzBin(180, sampleRate, fftSize), hzBin(400, sampleRate, fftSize))));
        let humHz = 0;
        let humDb = -120;
        for (const hz of [50, 60]) {
          const db = peakAround(freqDb, hzBin(hz, sampleRate, fftSize), 1);
          if (db > humDb) {
            humDb = db;
            humHz = hz;
          }
        }
        const harmonic = peakAround(freqDb, hzBin(humHz * 2, sampleRate, fftSize), 1);
        const present = humDb - floor >= cfg.hum.prominenceDb && harmonic > floor + 4 && levelDb > -55;
        if (present) {
          if (!state.humSince || state.humHz !== humHz) {
            state.humSince = now;
            state.humHz = humHz;
          }
          if (now - state.humSince >= cfg.hum.holdMs) {
            result.hum = { hz: humHz, db: humDb };
          }
        } else {
          state.humSince = 0;
        }
      }

      if (cfg.feedback.enabled) {
        const tone = findTone(freqDb, sampleRate, fftSize, cfg.feedback.minHz, cfg.feedback.maxHz);
        const candidate =
          tone &&
          tone.prominence >= cfg.feedback.prominenceDb &&
          tone.width <= cfg.feedback.maxWidthBins &&
          !tone.musical &&
          tone.db >= cfg.feedback.minDb;

        if (!candidate) {
          if (state.feedback && now - state.feedback.lastSeen > 700) state.feedback = null;
          else if (state.feedback?.alerted) {
            result.feedback = { hz: state.feedback.hz, db: state.feedback.db, levelDb };
          }
        } else {
          const same =
            state.feedback && Math.abs(tone.hz - state.feedback.hz) <= Math.max(80, state.feedback.hz * 0.08);
          if (!same) {
            state.feedback = {
              hz: tone.hz,
              db: tone.db,
              startDb: tone.db,
              since: now,
              lastSeen: now,
              alerted: false,
            };
          } else {
            state.feedback.hz = tone.hz;
            state.feedback.db = tone.db;
            state.feedback.lastSeen = now;
            const held = now - state.feedback.since;
            if (state.feedback.alerted || held >= cfg.feedback.holdMs) {
              state.feedback.alerted = true;
              result.feedback = { hz: tone.hz, db: tone.db, levelDb };
            }
          }
        }
      }

      return result;
    }

    return {
      process,
      updateSettings(next) {
        cfg = normalize(next || {});
      },
    };
  }

  return { createDetector, dbFromAmp };
});
