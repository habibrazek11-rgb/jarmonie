// Vérifie les contrastes WCAG 2.1 des couples couleur/fond du thème.
const hex = (h) => h.replace('#', '').match(/../g).map((x) => parseInt(x, 16) / 255);
const lum = (h) => hex(h).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)).reduce((a, c, i) => a + c * [0.2126, 0.7152, 0.0722][i], 0);
const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((m, n) => n - m); return (x + 0.05) / (y + 0.05); };
const pairs = [
  ['Lecteur « Scan prêt » (olive foncé sur olive clair)', '#3c461a', '#f0f2e4', 4.5],
  ['Lecteur « Scan en pause » (brun doré sur doré clair)', '#6b5320', '#f7f0e1', 4.5],
  ['Progression photo (blanc sur anthracite translucide ≈ #3a3d33)', '#ffffff', '#3a3d33', 4.5],
  ['Code lu (olive foncé sur blanc)', '#3c461a', '#ffffff', 4.5],
  ['Texte sur ivoire', '#272a21', '#faf8f2', 4.5],
  ['Texte secondaire sur blanc', '#5d6152', '#ffffff', 4.5],
  ['Texte secondaire sur ivoire', '#5d6152', '#faf8f2', 4.5],
  ['Blanc sur olive (bouton principal)', '#ffffff', '#4f5b21', 4.5],
  ['Blanc sur olive foncé (survol)', '#ffffff', '#3c461a', 4.5],
  ['Olive foncé sur olive-50 (sélection)', '#3c461a', '#f0f2e4', 4.5],
  ['Doré texte sur ivoire', '#7a5f22', '#faf8f2', 4.5],
  ['Doré texte sur doré-50', '#7a5f22', '#f7f0e1', 4.5],
  ['Doré accent sur blanc (élément graphique)', '#ae8c47', '#ffffff', 3],
  ['Anneau de focus olive foncé sur blanc', '#3c461a', '#ffffff', 3],
  ['Danger sur fond danger', '#a3321f', '#fbeae6', 4.5],
  ['Avertissement sur fond', '#855700', '#fbf0d9', 4.5],
  ['Succès sur fond', '#2f6b2a', '#e8f2e3', 4.5],
  ['Info sur fond', '#2b5a86', '#e6eef6', 4.5],
  ['Blanc sur danger (toast)', '#ffffff', '#a3321f', 4.5],
  ['Contour de champ sur blanc (WCAG 1.4.11)', '#8e8977', '#ffffff', 3],
  ['Contour de champ sur ivoire', '#8e8977', '#faf8f2', 3],
  // Navigation de marque (olive foncé)
  ['Libellé de navigation sur olive foncé', '#c9c6b2', '#3c461a', 4.5],
  ['Libellé de navigation (bas du dégradé)', '#c9c6b2', '#2f3714', 4.5],
  ['Texte clair sur olive foncé', '#e8e5d6', '#3c461a', 4.5],
  ['Onglet actif : olive foncé sur ivoire', '#3c461a', '#faf8f2', 4.5],
  ['Pastille « en ligne » sur olive foncé (graphique)', '#9fcf72', '#3c461a', 3],
  ['Pastille « hors ligne » sur olive foncé (graphique)', '#f2937c', '#3c461a', 3],
  ['Initiales anthracite sur doré (avatar)', '#272a21', '#ae8c47', 4.5],
  ['Texte clair sur tuile olive (vedette)', '#e8e5d6', '#4f5b21', 4.5],
  // Graphiques : marques face à la surface blanche
  ['Barre olive sur blanc (graphique)', '#4f5b21', '#ffffff', 3],
  ['Barre dorée sur blanc (graphique)', '#ae8c47', '#ffffff', 3],
  ['Olive foncé sur bandeau d’écart « juste »', '#2f6b2a', '#e8f2e3', 4.5],
];
let fail = 0;
for (const [name, fg, bg, min] of pairs) {
  const r = ratio(fg, bg);
  const ok = r >= min;
  if (!ok) fail++;
  console.log(`${ok ? '✔' : '✘'} ${r.toFixed(2).padStart(5)}:1  (min ${min})  ${name}`);
}
process.exit(fail ? 1 : 0);
