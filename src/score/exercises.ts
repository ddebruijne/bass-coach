// Built-in alphaTex scores. String numbers in alphaTex count from the highest
// string, so on a 4-string bass 4 = E, 3 = A, 2 = D, 1 = G.

const BEAT = '(KickHit HiHatClosed).8 HiHatClosed (SnareHit HiHatClosed) HiHatClosed (KickHit HiHatClosed) (KickHit HiHatClosed) (SnareHit HiHatClosed) HiHatClosed';

/** An original 6-bar E minor groove (Em-C-G-D, repeated) with a 16th-note fill. */
export const DEMO_TEX = `
\\title "Demo groove"
\\subtitle "E minor, 96 BPM"
\\tempo 96
\\track "Bass" \\staff {tabs} \\tuning (G2 D2 A1 E1) \\instrument 33
\\ro :8 0.4 0.4 r 0.4 :16 2.3 0.3 :8 2.4 3.4 0.4 |
:8 3.3 3.3 r 3.3 :16 5.3 3.3 :8 0.3 2.3 3.3 |
:8 3.4 3.4 r 3.4 :16 5.4 3.4 :8 2.2 0.2 x.4 |
\\rc 2 :8 5.3 5.3 r 5.3 :16 0.2{h} 2.2 :8 5.3 3.3 2.3 |
:16 0.4 0.4 2.4 3.4 2.3 0.3 2.3 3.3 :8 2.2 0.2 2.3 0.3 |
:4 0.4 :8 r 0.4 :2 0.4
\\track "Drums" \\instrument percussion \\articulation defaults
${Array(5).fill(BEAT).join(' | ')} | :4 KickHit (KickHit HiHatClosed) :2 (KickHit HiHatClosed)
`;

/** Eight bars of quarter notes on the open A string with a click, for latency calibration. */
export const CALIBRATION_TEX = `
\\title "Latency calibration"
\\subtitle "Play the open A string on every click"
\\tempo 90
\\track "Bass" \\staff {tabs} \\tuning (G2 D2 A1 E1) \\instrument 33
${Array(8).fill(':4 0.3 0.3 0.3 0.3').join(' | ')}
`;
