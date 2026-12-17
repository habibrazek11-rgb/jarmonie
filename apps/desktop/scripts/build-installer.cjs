/**
 * Construit l'installateur NSIS Windows x64 avec electron-builder.
 *
 * electron-builder exécute normalement un installateur intermédiaire non signé pour en extraire
 * le désinstalleur. Sur un poste où le Contrôle intelligent des applications (Smart App Control)
 * est actif, Windows bloque cette exécution (« spawn UNKNOWN »). On active donc l'extracteur
 * statique d'electron-builder (UninstallerReader, pur JavaScript, déjà utilisé sur macOS) :
 * aucun exécutable n'est lancé pendant le build. JARMONIE_STATIC_UNINSTALLER=0 rétablit le comportement d'origine.
 */
const macosVersion = require('app-builder-lib/out/util/macosVersion');
const { build, Platform, Arch } = require('electron-builder');

if (process.env.JARMONIE_STATIC_UNINSTALLER !== '0') {
  // Seul NsisTarget consulte cet indicateur : il choisit alors UninstallerReader.exec.
  macosVersion.isMacOsCatalina = () => true;
}

build({
  targets: Platform.WINDOWS.createTarget('nsis', Arch.x64),
  config: 'electron-builder.yml',
  publish: 'never',
})
  .then((files) => console.log('✔ Artefacts :\n  ' + files.join('\n  ')))
  .catch((err) => {
    console.error(err);
    process.exit(1);
  });
