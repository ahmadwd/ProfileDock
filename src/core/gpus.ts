import type { Fingerprint } from './types';

/** Graphics cards a profile can report, per operating system. Also used by the window, so no Node imports here. */
const GPUS: Record<Fingerprint['os'], [vendor: string, renderer: string][]> = {
  mac: ['M1', 'M2', 'M3', 'M4'].map((m) => ['Google Inc. (Apple)', `ANGLE (Apple, ANGLE Metal Renderer: Apple ${m}, Unspecified Version)`]),
  windows: ([['Intel', 'Intel(R) UHD Graphics 770 (0x00004680)'], ['Intel', 'Intel(R) UHD Graphics 630 (0x00003E92)'], ['Intel', 'Intel(R) Iris(R) Xe Graphics (0x00009A49)'], ['NVIDIA', 'NVIDIA GeForce RTX 3060 (0x00002504)'], ['NVIDIA', 'NVIDIA GeForce GTX 1650 (0x00001F82)']])
    .map(([v, r]) => [`Google Inc. (${v})`, `ANGLE (${v}, ${r} Direct3D11 vs_5_0 ps_5_0, D3D11)`]),
  linux: [['Google Inc. (Intel)', 'ANGLE (Intel, Mesa Intel(R) UHD Graphics 770 (ADL-S GT1), OpenGL 4.6)']],
};
export const gpusFor = (os: Fingerprint['os']) => GPUS[os];
