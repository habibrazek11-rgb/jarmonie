/**
 * Jar'Monie : envoi des emails du Club avec votre compte Gmail (gratuit, 100 emails par jour).
 * À coller en entier dans script.google.com, puis Déployer > Nouveau déploiement > Application Web :
 *   Exécuter en tant que : Moi
 *   Qui a accès : Tout le monde
 * L'adresse obtenue (…/exec) est secrète : elle se colle seulement dans la configuration du serveur, GMAIL_SCRIPT_URL.
 */
function doPost(e) {
  try {
    if (MailApp.getRemainingDailyQuota() < 1) return reply({ ok: false, code: 'limit' });
    const m = JSON.parse(e.postData.contents);
    MailApp.sendEmail({ to: m.to, subject: m.subject, body: m.text, name: m.name });
    return reply({ ok: true });
  } catch (err) {
    const message = String((err && err.message) || err);
    return reply({ ok: false, code: /too many|trop de fois|limit/i.test(message) ? 'limit' : /invalid|incorrect|recipient|destinataire/i.test(message) ? 'address' : 'other', message: message });
  }
}

/** Page affichée quand on ouvre l'adresse dans un navigateur : permet de vérifier l'installation. */
function doGet() {
  return ContentService.createTextOutput("Jar'Monie : les emails sont prêts.");
}

function reply(result) {
  return ContentService.createTextOutput(JSON.stringify(result)).setMimeType(ContentService.MimeType.JSON);
}
