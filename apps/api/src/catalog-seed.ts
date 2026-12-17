/**
 * Catalogue Jar'Monie d'après « JarMonie_codes_barres_56_produits.pdf » (Code 128 interne 84001001–84001056).
 * Les prix et stocks ne figurent pas dans le document : les produits sont créés à 0 et
 * restent invendables (« Prix à définir ») tant qu'un administrateur n'a pas saisi leur prix.
 */
export const CATEGORIES = [
  'Piments', 'Eaux florales', "Huiles d'olive", 'Bsissa & Zrir', 'Harissa', 'Céréales & Granola',
  'Mélanges & infusions', 'Chocolat', 'Conserves', 'Confitures',
] as const;

type Cat = (typeof CATEGORIES)[number];

/** Teinte de chaque catégorie, choisie dans la charte du logotype. */
export const CATEGORY_COLOR: Record<Cat, 'olive' | 'gold' | 'sage' | 'sand' | 'ink'> = {
  Piments: 'gold', 'Eaux florales': 'sage', "Huiles d'olive": 'olive', 'Bsissa & Zrir': 'sand', Harissa: 'ink',
  'Céréales & Granola': 'gold', 'Mélanges & infusions': 'sage', Chocolat: 'ink', Conserves: 'olive', Confitures: 'sand',
};
const D = 'Doypack';

export const CATALOG: [barcode: string, name: string, variant: string | null, category: Cat][] = [
  ['84001001', 'Peperoncino Fort', '250 g', 'Piments'],
  ['84001002', 'Peperoncino Doux', '250 g', 'Piments'],
  ['84001003', 'Eau florale de feuilles de bigaradier', '250 ml', 'Eaux florales'],
  ['84001004', "Huile d'olive extra vierge", '250 ml', "Huiles d'olive"],
  ['84001005', 'Eau florale de rose', '250 ml', 'Eaux florales'],
  ['84001006', "Eau florale de fleur d'oranger", '250 ml', 'Eaux florales'],
  ['84001007', 'Eau florale de géranium', '250 ml', 'Eaux florales'],
  ['84001008', "Huile d'olive extra vierge", '500 ml', "Huiles d'olive"],
  ['84001009', "Eau florale de fleur d'oranger", '500 ml', 'Eaux florales'],
  ['84001010', 'Eau florale de rose', '500 ml', 'Eaux florales'],
  ['84001011', 'Eau florale de géranium', '500 ml', 'Eaux florales'],
  ['84001012', 'Eau florale de feuilles de bigaradier', '500 ml', 'Eaux florales'],
  ['84001013', 'Bsissa Zamnya', '100 g', 'Bsissa & Zrir'],
  ['84001014', 'Bsissa aux fruits secs', '100 g', 'Bsissa & Zrir'],
  ['84001015', 'Zrir Noisette', '100 g', 'Bsissa & Zrir'],
  ['84001016', 'Magnum', '100 g', 'Bsissa & Zrir'],
  ['84001017', 'Bsissa Zamnya', '280 g', 'Bsissa & Zrir'],
  ['84001018', 'Bsissa aux fruits secs', '280 g', 'Bsissa & Zrir'],
  ['84001019', 'Zrir Noisette', '280 g', 'Bsissa & Zrir'],
  ['84001020', 'Magnum', '280 g', 'Bsissa & Zrir'],
  ['84001021', "Harissa L'Originelle", '100 g', 'Harissa'],
  ['84001022', 'Harissa La Signature', '100 g', 'Harissa'],
  ['84001023', "Harissa L'Originelle", '500 g', 'Harissa'],
  ['84001024', 'Harissa La Signature', '500 g', 'Harissa'],
  ['84001025', 'Granola', '150 g', 'Céréales & Granola'],
  ['84001026', 'Granola', '300 g', 'Céréales & Granola'],
  ['84001027', 'Épices de Carthage', D, 'Mélanges & infusions'],
  ['84001028', 'Rubis de Tunisie', D, 'Mélanges & infusions'],
  ['84001029', "Jardin d'Agrumes", D, 'Mélanges & infusions'],
  ['84001030', 'Souffle de Maquis', D, 'Mélanges & infusions'],
  ['84001031', 'Move & Fresh', D, 'Mélanges & infusions'],
  ['84001032', "L'Envol Léger", D, 'Mélanges & infusions'],
  ['84001033', 'Douceur de Maman', D, 'Mélanges & infusions'],
  ['84001034', 'Douce Nuit', D, 'Mélanges & infusions'],
  ['84001035', 'Secret de Rose', D, 'Mélanges & infusions'],
  ['84001036', 'Amandes au chocolat', D, 'Chocolat'],
  ['84001037', 'Noisettes au chocolat', D, 'Chocolat'],
  ['84001038', 'Cacahuètes au chocolat', D, 'Chocolat'],
  ['84001039', 'Fraises au chocolat', D, 'Chocolat'],
  ['84001040', 'Noix de cajou au chocolat', D, 'Chocolat'],
  ['84001041', 'Gaufrettes au chocolat', D, 'Chocolat'],
  ['84001042', 'Bsissa aux fruits secs', D, 'Bsissa & Zrir'],
  ['84001043', 'Bsissa Zemnia', D, 'Bsissa & Zrir'],
  ['84001044', "Mini'Monie – Bsissa pour enfants", D, 'Bsissa & Zrir'],
  ['84001045', 'Sorgho', D, 'Céréales & Granola'],
  ['84001046', 'Sorgho aux fruits secs', D, 'Céréales & Granola'],
  ['84001047', 'Salade méchouia – boîte métallique', '1 kg', 'Conserves'],
  ['84001048', 'Salade méchouia – boîte métallique', '500 g', 'Conserves'],
  ['84001049', 'Salade méchouia – boîte métallique', '400 g', 'Conserves'],
  ['84001050', 'Salade méchouia – boîte métallique', '250 g', 'Conserves'],
  ['84001051', 'Confiture de grenade aux fruits secs', '400 g', 'Confitures'],
  ['84001052', 'Confiture de grenade aux fruits secs', '250 g', 'Confitures'],
  ['84001053', 'Confiture de grenade', '400 g', 'Confitures'],
  ['84001054', 'Confiture de grenade', '250 g', 'Confitures'],
  ['84001055', "Marmelade d'orange amère", '400 g', 'Confitures'],
  ['84001056', "Marmelade d'orange amère", '250 g', 'Confitures'],
];
