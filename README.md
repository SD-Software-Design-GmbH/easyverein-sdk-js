# easyVerein SDK für TypeScript und JavaScript

Mitglieder, Kontakte, Rechnungen und alle anderen Daten aus [easyVerein](https://easyverein.com) im eigenen Programm lesen und ändern, ohne sich um API-Schlüssel, Seiten und Rate Limits zu kümmern.

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

## Loslegen

Benötigt Node.js 20.19 oder neuer, mit TypeScript Version 5 oder neuer und `@types/node`. Das SDK läuft nur auf dem Server, in einer Webseite hätte jeder Besucher Zugriff auf den Schlüssel.

```bash
npm install easyverein
```

1. In easyVerein unter [Einstellungen → API](https://easyverein.com/app/settings/easyVereinApi/) einen eigenen API-Schlüssel für dein Programm erzeugen.
2. Den Schlüssel in eine Datei schreiben, die nur dein Programm lesen und ändern darf, zum Beispiel `easyverein.key`. Sie gehört nicht ins Repository und nicht in den Ordner eines Webservers.
3. Loslegen:

```ts
import { Client, keyFile } from 'easyverein';

const client = new Client({ keyStore: keyFile('easyverein.key') });

const members = await client.list('member', {
  filter: { is_application: false, has_left: false },
  fields: ['membership_number', { contact_details: ['name', 'primary_email'] }],
});

for (const member of members) {
  console.log(member.membership_number, member.contact_details.name);
}
```

## Was das SDK übernimmt

- **Schlüssel erneuern:** Ein API-Schlüssel gilt 30 Tage. Das SDK erneuert ihn ab Tag 15 und speichert den neuen in der Datei. Dafür muss dein Programm zwischen Tag 15 und 30 mindestens einmal laufen. Mehrere Programme auf demselben Rechner können die Datei gleichzeitig nutzen.
- **Alle Seiten laden:** `list` liefert alle Einträge, nicht nur die erste Seite.
- **Rate Limit:** Bei zu vielen Anfragen wartet das SDK so lange, wie die API vorgibt, und versucht es bis zu fünfmal.
- **Fehler:** Jede Fehlerantwort wird zu einem Fehler mit der Meldung der API.
- **Tippfehler:** Der Editor schlägt Endpunkte, Filter und die wichtigsten Felder vor. Unbekannte und leere Filter lehnt das SDK ab, weil die API sie ignorieren und alle Einträge liefern würde.

## Lesen und ändern

| Aufruf                                                             | Wirkung                                                |
| ------------------------------------------------------------------ | ------------------------------------------------------ |
| `client.list('member', { filter, fields })`                        | alle Einträge laden                                    |
| `client.iterate('member', { filter, fields })`                     | sehr lange Listen nach und nach lesen, mit `for await` |
| `client.count('member', { filter })`                               | zählen, ohne die Einträge zu laden                     |
| `client.get('member', id, { fields })`                             | einen Eintrag laden                                    |
| `client.create('task', { name: 'Halle buchen' })`                  | Eintrag anlegen                                        |
| `client.update('member', id, { join_date: '2027-01-01' })`         | einzelne Felder ändern                                 |
| `client.delete('member', id)`                                      | löschen, bei den meisten Endpunkten in den Papierkorb  |
| `client.restore('member', id)`                                     | aus dem Papierkorb zurückholen                         |
| `client.changes('member', since)`                                  | nur laden, was sich geändert hat                       |
| `client.deleted('member', since)`                                  | nur laden, was in den Papierkorb kam                   |
| `client.bulkCreate('contact-details', entries)`                    | viele Einträge mit wenigen Anfragen anlegen            |
| `client.bulkUpdate('member', entries)`                             | viele Einträge mit wenigen Anfragen ändern             |
| `client.upload('member', id, 'profile_picture', file, 'bild.png')` | Datei hochladen                                        |
| `client.download(invoice.path)`                                    | Datei herunterladen                                    |
| `client.request('GET', 'member/12/additional-info')`               | jede andere Anfrage                                    |

Der erste Wert ist der Name des Endpunkts aus der [API-Referenz](https://docs.easyverein.com/api/reference/). Statt einer ID kannst du auch den Eintrag selbst oder seine URL übergeben.

Mit `fields` legst du fest, was geladen wird. Ein Objekt wählt Felder eines verknüpften Eintrags. Ohne `fields` sind Verknüpfungen nur URLs.

Willst du Einträge ändern oder löschen, lade sie vorher mit `list`. Bei `iterate` verschieben sich sonst die Seiten, und Einträge werden übersprungen.

## Häufige Aufgaben

```ts
const member = await client.members.create({
  contact: { first_name: 'Erika', family_name: 'Mustermann', private_email: 'erika@example.org' },
  email_or_user_name: 'erika@example.org',
});

await client.members.acceptApplication(applicationId);
await client.members.addToGroup(member, groupId, '2027-01-01');
await client.members.removeFromGroup(member, groupId, '2027-12-31');
await client.members.setCustomField(member, customFieldId, 'XL');

await client.invoices.create({
  kind: 'revenue',
  contact: contactId,
  description: 'Mitgliedsbeitrag 2027',
  items: [{ title: 'Mitgliedsbeitrag', quantity: 1, unitPrice: 60 }],
  pdf: await openAsBlob('rechnung.pdf'),
});
```

- **Mitglied anlegen:** Ein Mitglied besteht aus Kontakt und Mitgliedschaft. Lehnt die API das Mitglied ab, legt das SDK den Kontakt in den Papierkorb.
- **Gruppen und eigene Felder:** Das SDK ändert einen vorhandenen Eintrag oder legt einen neuen an, je nachdem, was schon da ist.
- **Rechnung:** Das SDK rechnet die Summe aus. Die Rechnung bleibt ein Entwurf, bis du `finalize: true` setzt. Danach lässt sie sich nicht mehr ändern.

Fertige Programme zum Ausprobieren liegen in [`examples`](examples).

### Massenoperationen

`bulkCreate` und `bulkUpdate` schicken 100 Einträge je Anfrage. Die API legt nicht alles oder nichts an: Jedes Ergebnis hat einen eigenen `status`, gescheiterte Einträge fehlen.

```ts
const results = await client.bulkCreate('member-group-assignment', entries);
const failed = results.filter(({ status }) => status >= 400);
```

### Änderungsanfragen

Mitglieder beantragen Änderungen an Bankdaten und manchen eigenen Feldern. Admins nehmen sie an oder lehnen sie ab:

```ts
for (const request of await client.changeRequests.list()) {
  if (request.field_name === 'iban') await client.changeRequests.accept(request);
}
```

### Mitgliedsausweise prüfen

Steht im Ausweis-Template `qr_code_content_type` auf `3`, enthält der QR-Code einen Prüf-Link. Gib einfach weiter, was der Scanner gelesen hat:

```ts
const { valid, card } = await client.passes.verify(scannedText);
```

Ohne API-Schlüssel, etwa an einem öffentlichen Einlass, geht das mit `verifyPass(scannedText)`. Admins des Vereins bekommen mit `client.passes.verify` zusätzlich den Ausweis mit dem Mitglied.

## Anmelden als Mitglied

Arbeitet dein Programm für eine Person, zum Beispiel eine App, meldet sie sich mit ihren Zugangsdaten an. Das Programm darf dann genau das, was die Person in easyVerein darf:

```ts
import { getUserToken, TwoFactorRequiredError } from 'easyverein';

try {
  token = await getUserToken({ club: 'TSV1', username: 'max@example.org', password });
} catch (error) {
  if (!(error instanceof TwoFactorRequiredError)) throw error;
  token = await getUserToken({ club: 'TSV1', username: 'max@example.org', password, twoFactorCode });
}
```

Speichere nur das Token, nie das Passwort, zum Beispiel mit `keyFile`. Es wird wie ein API-Schlüssel erneuert. `client.me()` liefert dann das eigene Mitglied.

## Fehler behandeln

```ts
import { NotFoundError, ValidationError } from 'easyverein';

try {
  await client.update('member', id, { join_date: 'morgen' });
} catch (error) {
  if (error instanceof ValidationError) console.error(error.fieldErrors);
  else if (error instanceof NotFoundError) console.error('Dieses Mitglied gibt es nicht');
  else throw error;
}
```

Alle Fehler der API sind ein `ApiError` mit `status`, `body` und `message`. Daneben gibt es `AuthenticationError`, `PermissionError` und `RateLimitError`. Ist easyVerein nicht erreichbar oder antwortet nicht rechtzeitig, wirft das SDK den Fehler von `fetch`.

## Schlüssel woanders speichern

Läuft dein Programm auf mehreren Servern, gehört der Schlüssel in eine Datenbank. Dafür gibst du statt `keyFile` ein eigenes Objekt an:

```ts
const keyStore = {
  load: () => readKey(),
  update: (exchange) =>
    database.transaction(async (transaction) => {
      const key = await transaction.readKeyForUpdate();
      await transaction.saveKey(await exchange(key));
    }),
};
```

Wichtig ist die Sperre beim Lesen: Nur ein Programm darf den Schlüssel gleichzeitig erneuern, der alte ist danach sofort ungültig.

Mit `new Client({ apiKey })` wird der Schlüssel nie erneuert. Das passt für einmalige Skripte.

## Grenzen

- Die Typen der Antworten stammen aus der OpenAPI-Beschreibung von easyVerein. Bei Mitgliedern, Kontakten, Gruppen, eigenen Feldern, Rechnungen, Buchungen, Terminen, Teilnahmen und Aufgaben weiß der Editor zusätzlich, auf welchen Eintrag eine Verknüpfung zeigt, und schlägt dessen Felder vor.
- Das SDK ist ein ES-Modul. Mit `require` funktioniert es ab Node.js 20.19.
- `changes` kann einen Eintrag zweimal liefern. Aktualisiere vorhandene Einträge, statt sie neu anzulegen.
- `changes` meldet keine gelöschten Einträge, dafür gibt es `deleted`. Endgültig gelöschte Einträge findet nur ein Abgleich aller IDs, siehe [Änderungen abholen](https://docs.easyverein.com/api/delta-sync#geloschte-eintrage).

## Entwickeln

```bash
npm ci
npm run check
```

`npm run generate` erzeugt die Typen für Filter, Eingaben und Antworten neu aus der [OpenAPI-Beschreibung](https://easyverein.com/api/v3.0/openapi.json). Eine GitHub Action macht das jeden Montag und schreibt die Änderungen der API in den [Changelog](CHANGELOG.md). Sind alle Prüfungen grün, landet das direkt auf `main`, sonst als Pull Request.

Zum Veröffentlichen die Version in `package.json` erhöhen, auf `main` committen und den passenden Tag pushen, zum Beispiel `v1.0.1`. Die Action prüft alles noch einmal und veröffentlicht das Paket auf npm.

---

[easyVerein](https://easyverein.com) ist ein Produkt der [SD Software-Design GmbH](https://software-design.de) · [MIT-Lizenz](LICENSE)
