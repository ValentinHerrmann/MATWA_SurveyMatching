/**
 * Imprint and privacy notice (German law: § 5 DDG, Art. 13 GDPR), in German and English. The German text is the
 * binding one. Values in [[…]] are placeholders the operator still has to fill in.
 */
import type { Locale } from './i18n/index.svelte';

export const OPERATOR = {
  name: 'Valentin Herrmann',
  street: 'Arcisstraße 21',
  city: '80333 München',
  country: { de: 'Deutschland', en: 'Germany' },
  email: '[[E-MAIL-ADRESSE EINTRAGEN]]',
  hoster: '[[HOSTING-ANBIETER MIT ANSCHRIFT EINTRAGEN]]',
} as const;

const address = (l: Locale) => `${OPERATOR.name}  \n${OPERATOR.street}  \n${OPERATOR.city}  \n${OPERATOR.country[l]}`;

const imprintDe = `# Impressum

## Angaben gemäß § 5 DDG

${address('de')}

## Kontakt

E-Mail: ${OPERATOR.email}

## Verantwortlich für den Inhalt nach § 18 Abs. 2 MStV

${OPERATOR.name}, Anschrift wie oben.

## Hinweise

Dieses Angebot ist ein nicht-kommerzielles Werkzeug für die Zuteilung von Projekten in der Lehre.

**Inhalte der Umfragen.** Titel, Beschreibungen, Dateien und Antworten in den Umfragen werden von den jeweiligen Lehrenden und Studierenden eingestellt. Für diese Inhalte sind die jeweiligen Nutzerinnen und Nutzer verantwortlich. Als Diensteanbieter bin ich nach den §§ 7 ff. DDG nicht verpflichtet, übermittelte oder gespeicherte fremde Informationen zu überwachen. Wird mir eine Rechtsverletzung bekannt, entferne ich den betreffenden Inhalt umgehend.

**Externe Links.** Für Inhalte verlinkter externer Seiten (z. B. MATWA) sind ausschließlich deren Betreiber verantwortlich.

**Streitschlichtung.** Ich bin nicht bereit und nicht verpflichtet, an Streitbeilegungsverfahren vor einer Verbraucherschlichtungsstelle teilzunehmen.
`;

const imprintEn = `# Imprint

*This is a translation for convenience. The German version is legally binding.*

## Information according to § 5 DDG (German Digital Services Act)

${address('en')}

## Contact

E-mail: ${OPERATOR.email}

## Responsible for content according to § 18 (2) MStV

${OPERATOR.name}, address as above.

## Notes

This service is a non-commercial tool for allocating projects in teaching.

**Survey content.** Titles, descriptions, files and answers in surveys are provided by the respective lecturers and students, who are responsible for them. As a service provider I am not obliged under §§ 7 ff. DDG to monitor third-party information that is transmitted or stored. If I become aware of an infringement, I will remove the content concerned without delay.

**External links.** The operators of linked external sites (e.g. MATWA) are solely responsible for their content.

**Dispute resolution.** I am neither willing nor obliged to take part in dispute resolution proceedings before a consumer arbitration board.
`;

const privacyDe = `# Datenschutzerklärung

## 1. Verantwortlicher

${address('de')}  \nE-Mail: ${OPERATOR.email}

Eine Datenschutzbeauftragte bzw. ein Datenschutzbeauftragter ist nicht bestellt, da keine gesetzliche Pflicht dazu besteht.

## 2. Überblick

Dieses Angebot dient dazu, dass Lehrende eine Umfrage anlegen, Studierende darin Projekte priorisieren und die Lehrenden daraus eine Zuteilung berechnen und veröffentlichen. Es gibt **keine Benutzerkonten, keine Werbung, keine Analyse- oder Tracking-Werkzeuge** und keine Einbindung von Schriftarten oder Skripten Dritter, mit Ausnahme der unten genannten Sicherheitsprüfung beim Anlegen einer Umfrage.

## 3. Hosting und Bereitstellung

Die Anwendung läuft auf einem Server von ${OPERATOR.hoster}. Der Datenverkehr wird über das Netzwerk der **Cloudflare, Inc.** (101 Townsend St., San Francisco, CA 94107, USA) geleitet, das als Reverse-Proxy und zum Schutz vor Angriffen dient. Dabei verarbeitet Cloudflare technisch notwendige Verbindungsdaten wie die IP-Adresse, den Zeitpunkt des Abrufs, die aufgerufene Adresse (ohne den geheimen Teil der Links nach „#“, den Browser nie übertragen) und Angaben zum Browser.

Rechtsgrundlage ist Art. 6 Abs. 1 lit. f DSGVO; das berechtigte Interesse liegt in einer sicheren und stabilen Bereitstellung. Mit dem Hoster und mit Cloudflare bestehen Verträge zur Auftragsverarbeitung (Art. 28 DSGVO). Cloudflare ist unter dem EU-US Data Privacy Framework zertifiziert; eine Übermittlung in die USA erfolgt auf Grundlage des Angemessenheitsbeschlusses der EU-Kommission (Art. 45 DSGVO).

Der Anwendungsserver selbst schreibt **keine Zugriffsprotokolle**. Für den Schutz vor Missbrauch (Begrenzung von Anmelde- und Codeversuchen) werden IP-Adressen kurzzeitig im Arbeitsspeicher gehalten und nicht dauerhaft gespeichert.

## 4. Umfragen anlegen (Lehrende)

Beim Anlegen einer Umfrage werden die von Ihnen eingegebenen Inhalte gespeichert: Titel, Beschreibung, Projekte, Kapazitäten, Fristen, Einstellungen sowie hochgeladene Dateien. Zum Schutz vor automatisiertem Missbrauch kann **Cloudflare Turnstile** eingesetzt werden. Turnstile wird nur auf der Seite „Neue Umfrage“ geladen und verarbeitet dafür u. a. IP-Adresse und Browsermerkmale (Art. 6 Abs. 1 lit. f DSGVO; berechtigtes Interesse: Schutz vor Spam und Missbrauch). Es werden keine Cookies zu Werbe- oder Analysezwecken gesetzt.

## 5. An Umfragen teilnehmen (Studierende)

Bei der Teilnahme werden **Name, die gewählte Reihenfolge der Projekte, ein optionaler Kommentar** sowie der Zeitpunkt der Abgabe gespeichert. Diese Angaben sehen nur die Lehrenden, die die Umfrage verwalten. Nach Veröffentlichung der Ergebnisse sind Ihr Name und Ihr zugeteiltes Projekt für alle sichtbar, die den Ergebnislink (und ggf. den Ergebniscode) kennen; die Lehrenden können die Ergebnisse auch nur intern sichtbar machen.

Die Lehrenden können Abgaben auch selbst eintragen oder aus Dateien importieren und die Daten exportieren (z. B. als CSV). Für diese Verarbeitung im Rahmen ihrer Lehrveranstaltung sind die jeweiligen Lehrenden bzw. ihre Hochschule verantwortlich; Rechtsgrundlage ist dort in der Regel Art. 6 Abs. 1 lit. e DSGVO i. V. m. dem jeweiligen Landeshochschulrecht oder Art. 6 Abs. 1 lit. a DSGVO (Einwilligung). Der Betreiber dieses Angebots verarbeitet die Daten insoweit als Auftragsverarbeiter bzw. technischer Dienstleister.

## 6. Verschlüsselung

Titel, Beschreibungen, Projekte, Namen, Kommentare, Prioritäten, Codes, Ergebnisse und Dateien werden **verschlüsselt gespeichert**. Die Schlüssel ergeben sich aus den geheimen Teilen der Links, den Zugangscodes und der Admin-PIN; der Server speichert sie nicht. Auch der Betreiber kann die Inhalte daher ohne diese Angaben nicht lesen.

## 7. Zuteilung über MATWA

Zur Berechnung der Zuteilung sendet der **Browser der Lehrenden** eine Instanz an den Dienst MATWA (matwa.optimalmatching.com bzw. matws.optimalmatching.com). Diese Instanz enthält **ausschließlich Nummern** (z. B. „Student 3 wählt Projekt 1, 4, 2“), keine Namen und keine Projekttitel. Rückschlüsse auf Personen sind dem Betreiber von MATWA damit nicht möglich. Beim Abruf wird dem Dienst technisch bedingt die IP-Adresse der Lehrenden übermittelt.

## 8. Cookies und lokaler Speicher

Es werden ausschließlich **technisch notwendige Cookies** gesetzt, um eine Anmeldung (Admin-Bereich, Zugangscode, Ergebniscode) für die Dauer einer Sitzung zu halten (§ 25 Abs. 2 Nr. 2 TDDDG). Im lokalen Speicher Ihres Browsers werden Ihre Einstellungen für Sprache und Farbschema sowie – nur auf Ihrem Gerät – ein Entwurf Ihrer Antwort gespeichert, bis Sie sie absenden. Diese Daten verlassen Ihr Gerät nicht und können jederzeit über die Browsereinstellungen gelöscht werden.

## 9. Speicherdauer

Jede Umfrage hat ein festes Löschdatum (höchstens ein Jahr nach Erstellung). Danach werden die Umfrage, alle Abgaben, Zuteilungen und Dateien **automatisch gelöscht**. Lehrende können eine Umfrage jederzeit früher löschen, einzelne Abgaben löschen oder ändern. Sicherungskopien enthalten nur verschlüsselte Daten und werden regelmäßig überschrieben.

## 10. Ihre Rechte

Sie haben das Recht auf Auskunft (Art. 15 DSGVO), Berichtigung (Art. 16), Löschung (Art. 17), Einschränkung der Verarbeitung (Art. 18), Datenübertragbarkeit (Art. 20) sowie Widerspruch gegen Verarbeitungen auf Grundlage von Art. 6 Abs. 1 lit. e oder f DSGVO (Art. 21). Da die Inhalte verschlüsselt sind, wenden Sie sich für Fragen zu einer bestimmten Umfrage am besten zunächst an die Lehrenden, die sie verwalten; sie können Ihre Angaben direkt einsehen, ändern und löschen.

Sie haben außerdem das Recht, sich bei einer Datenschutz-Aufsichtsbehörde zu beschweren, z. B. beim Bayerischen Landesamt für Datenschutzaufsicht (BayLDA), Promenade 18, 91522 Ansbach, www.lda.bayern.de.

## 11. Änderungen

Diese Erklärung wird angepasst, wenn sich das Angebot oder die Rechtslage ändert. Es gilt die jeweils hier veröffentlichte Fassung.
`;

const privacyEn = `# Privacy notice

*This is a translation for convenience. The German version is legally binding.*

## 1. Controller

${address('en')}  \nE-mail: ${OPERATOR.email}

No data protection officer has been appointed, as there is no legal obligation to do so.

## 2. Overview

Lecturers use this service to create a survey, students rank projects in it, and the lecturers compute and publish an allocation. There are **no user accounts, no advertising, no analytics or tracking tools**, and no third-party fonts or scripts, except for the security check when a survey is created (see below).

## 3. Hosting and delivery

The application runs on a server provided by ${OPERATOR.hoster}. Traffic is routed through the network of **Cloudflare, Inc.** (101 Townsend St., San Francisco, CA 94107, USA), which acts as a reverse proxy and protects against attacks. Cloudflare processes technically necessary connection data such as the IP address, time of access, the requested address (without the secret part of links after “#”, which browsers never send) and browser details.

The legal basis is Art. 6 (1) (f) GDPR; the legitimate interest is a secure and reliable service. Data processing agreements (Art. 28 GDPR) are in place with the host and with Cloudflare. Cloudflare is certified under the EU-US Data Privacy Framework; transfers to the USA are based on the European Commission's adequacy decision (Art. 45 GDPR).

The application server itself writes **no access logs**. To prevent abuse (limiting login and code attempts), IP addresses are kept briefly in memory and are not stored permanently.

## 4. Creating surveys (lecturers)

When you create a survey, the content you enter is stored: title, description, projects, capacities, deadlines, settings and uploaded files. **Cloudflare Turnstile** may be used to protect against automated abuse. Turnstile is loaded only on the “New survey” page and processes, among other things, the IP address and browser characteristics (Art. 6 (1) (f) GDPR; legitimate interest: protection against spam and abuse). No cookies are set for advertising or analytics.

## 5. Taking part in surveys (students)

When you take part, your **name, your ranking of the projects, an optional comment** and the time of submission are stored. Only the lecturers managing the survey can see these. Once results are published, your name and assigned project are visible to anyone who has the results link (and, if set, the results code); lecturers can also keep results internal.

Lecturers can also enter submissions themselves, import them from files, and export the data (e.g. as CSV). The lecturers or their university are responsible for this processing as part of their course; the legal basis there is usually Art. 6 (1) (e) GDPR together with the applicable higher-education law, or Art. 6 (1) (a) GDPR (consent). The operator of this service processes the data on their behalf as a processor or technical service provider.

## 6. Encryption

Titles, descriptions, projects, names, comments, rankings, codes, results and files are **stored encrypted**. The keys are derived from the secret parts of the links, the access codes and the admin PIN; the server does not store them. Without these, not even the operator can read the content.

## 7. Allocation via MATWA

To compute the allocation, the **lecturer's browser** sends an instance to the MATWA service (matwa.optimalmatching.com / matws.optimalmatching.com). This instance contains **numbers only** (e.g. “student 3 ranks projects 1, 4, 2”), no names and no project titles, so the MATWA operator cannot identify anyone. As with any web request, the lecturer's IP address is transmitted to the service.

## 8. Cookies and local storage

Only **technically necessary cookies** are set, to keep a sign-in (admin area, access code, results code) for the duration of a session (§ 25 (2) no. 2 TDDDG). Your browser's local storage keeps your language and colour-scheme settings and – on your device only – a draft of your answer until you submit it. This data does not leave your device and can be deleted at any time in your browser settings.

## 9. Retention

Every survey has a fixed deletion date (at most one year after creation). After that, the survey, all submissions, allocations and files are **deleted automatically**. Lecturers can delete a survey earlier at any time, and can delete or change individual submissions. Backups contain encrypted data only and are overwritten regularly.

## 10. Your rights

You have the right of access (Art. 15 GDPR), rectification (Art. 16), erasure (Art. 17), restriction of processing (Art. 18), data portability (Art. 20) and to object to processing based on Art. 6 (1) (e) or (f) GDPR (Art. 21). Because content is encrypted, please first contact the lecturers managing the survey in question; they can view, change and delete your data directly.

You also have the right to lodge a complaint with a data protection supervisory authority, e.g. the Bavarian Data Protection Authority (BayLDA), Promenade 18, 91522 Ansbach, Germany, www.lda.bayern.de.

## 11. Changes

This notice is updated when the service or the law changes. The version published here applies.
`;

export const legalText: Record<'imprint' | 'privacy', Record<Locale, string>> = {
  imprint: { de: imprintDe, en: imprintEn },
  privacy: { de: privacyDe, en: privacyEn },
};
