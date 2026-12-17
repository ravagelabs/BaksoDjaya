// Warna utama toko (diatur lewat Tide). Kosong -> warna bawaan dari style.css.
const VAR = ["--primary", "--primary-hover", "--ring", "--secondary", "--secondary-foreground"];

function campur(hex, ke, t) {
  const a = hex.match(/\w\w/g).map((h) => parseInt(h, 16));
  const b = ke.match(/\w\w/g).map((h) => parseInt(h, 16));
  return `#${a.map((v, i) => Math.round(v + (b[i] - v) * t).toString(16).padStart(2, "0")).join("")}`;
}

export function terapkanWarna(hex) {
  const root = document.documentElement.style;
  if (!/^#[0-9a-f]{6}$/i.test(hex || "")) {
    VAR.forEach((v) => root.removeProperty(v));
    return;
  }
  root.setProperty("--primary", hex);
  root.setProperty("--primary-hover", campur(hex, "#000000", 0.14));
  root.setProperty("--ring", hex);
  root.setProperty("--secondary", campur(hex, "#ffffff", 0.9));
  root.setProperty("--secondary-foreground", hex);
}
