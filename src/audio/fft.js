function fftMagnitudesDb(timeDomain) {
  const n = timeDomain.length;
  const re = new Float64Array(n);
  const im = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const window = 0.5 * (1 - Math.cos((2 * Math.PI * i) / (n - 1)));
    re[i] = timeDomain[i] * window;
  }

  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      [re[i], re[j]] = [re[j], re[i]];
    }
  }

  for (let len = 2; len <= n; len <<= 1) {
    const half = len >> 1;
    const angle = (-2 * Math.PI) / len;
    const wRe = Math.cos(angle);
    const wIm = Math.sin(angle);
    for (let i = 0; i < n; i += len) {
      let curRe = 1;
      let curIm = 0;
      for (let j = 0; j < half; j++) {
        const even = i + j;
        const odd = even + half;
        const tRe = curRe * re[odd] - curIm * im[odd];
        const tIm = curRe * im[odd] + curIm * re[odd];
        re[odd] = re[even] - tRe;
        im[odd] = im[even] - tIm;
        re[even] += tRe;
        im[even] += tIm;
        const nextRe = curRe * wRe - curIm * wIm;
        curIm = curRe * wIm + curIm * wRe;
        curRe = nextRe;
      }
    }
  }

  const bins = n / 2;
  const db = new Float32Array(bins);
  for (let i = 0; i < bins; i++) {
    const mag = Math.hypot(re[i], im[i]) / (n / 2);
    db[i] = mag > 1e-12 ? 20 * Math.log10(mag) : -120;
  }
  return db;
}

module.exports = { fftMagnitudesDb };
