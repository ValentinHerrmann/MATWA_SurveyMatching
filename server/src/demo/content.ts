import type { FileVisibility } from '@matwa/shared';
import type { DemoLang } from './registry';

/**
 * Content of the read-only demo survey. Bump DEMO_CONTENT_VERSION after any change: running servers then replace their
 * demo surveys. After changing options, capacities or rankings, regenerate the MATWA results with
 * `pnpm --filter ./server run demo:matwa` (a unit test fails while they do not match).
 *
 * The rankings are chosen to be realistic (most students want the same three workshops, so at most half can get their
 * first choice) and so that MATWA's algorithms disagree without a clear winner: Greedy gives the most first choices but
 * sends three students to their 4th choice, Generous sends nobody below a 3rd choice but gives fewer first choices,
 * Cost-optimal lies in between, and the lottery-based Stable algorithms leave students without a place.
 */
export const DEMO_CONTENT_VERSION = 2;
/** Seed of the student lottery for the stored MATWA results. */
export const DEMO_SEED = 'demo-v2';

type L = Record<DemoLang, string>;

export interface DemoFile {
  name: L;
  visibility: FileVisibility;
  /** A generated one-page PDF … */
  pdf?: { title: L; lines: L[] };
  /** … a Markdown file … */
  md?: L;
  /** … or the generated robot picture, embedded in the description where it says {{image}}. */
  image?: true;
}

export interface DemoOption {
  key: string;
  title: L;
  descriptionMd: L;
  capacity: number;
  withdrawn?: boolean;
  files?: DemoFile[];
}

export interface DemoStudent {
  name: string;
  /** Option keys, best first. */
  ranking: string[];
  comment?: L;
  /** Submitted by the student through the survey link, or entered by the teacher (import of paper forms). */
  via: 'student' | 'import';
  /** Unlocked by the teacher: the student may submit again. */
  unlocked?: boolean;
}

export const DEMO_SURVEY = {
  title: { de: 'Projekttage – Workshop-Wahl (Demo)', en: 'Project days – choose your workshop (demo)' } as L,
  descriptionMd: {
    de: `Vom **8. bis 10. Juli** finden die Projekttage statt. Alle nehmen an **genau einem Workshop** teil.

So funktioniert die Wahl:

1. Lies dir die Workshops durch. Bei manchen gibt es Anhänge mit mehr Infos.
2. Wähle **2 bis 4 Workshops** und bring sie in deine Reihenfolge (1 = am liebsten).
3. Schick deine Wahl ab. Danach kannst du sie nicht mehr ändern.

Wir versuchen, möglichst viele Erstwünsche zu erfüllen. Die Plätze sind aber begrenzt: Je mehr Workshops du wählst, desto besser sind deine Chancen auf einen Platz, den du magst.

> Fragen? Schreib an Frau Berger vom Projekttage-Team.`,
    en: `The project days take place from **8 to 10 July**. Everyone takes part in **exactly one workshop**.

How to choose:

1. Read through the workshops. Some have attachments with more information.
2. Pick **2 to 4 workshops** and put them in your order (1 = favourite).
3. Send your choice. You cannot change it afterwards.

We try to give as many people as possible their first choice. Places are limited, though: the more workshops you pick, the better your chances of a place you like.

> Questions? Write to Ms Berger from the project days team.`,
  } as L,
  minRank: 2,
  maxRank: 4,
  commentEnabled: true,
  timezone: 'Europe/Berlin',
  accessCode: { de: 'PROJEKT27', en: 'PROJECT27' } as L,
  resultsCode: { de: 'ERGEBNIS27', en: 'RESULTS27' } as L,
  /** Days from seeding until the deadline and until expiry. The demo is seeded again a week before the deadline. */
  closesInDays: 21,
  expiresInDays: 60,
  files: [
    {
      name: { de: 'Ablaufplan-Projekttage.pdf', en: 'Project-days-schedule.pdf' },
      visibility: 'both',
      pdf: {
        title: { de: 'Ablaufplan Projekttage', en: 'Project days schedule' },
        lines: [
          { de: 'Montag, 8. Juli', en: 'Monday, 8 July' },
          { de: '  08:00  Begrüßung in der Aula', en: '  08:00  Welcome in the assembly hall' },
          { de: '  08:30  Start in den Workshops', en: '  08:30  Workshops start' },
          { de: '  12:30  Mittagessen in der Mensa', en: '  12:30  Lunch in the canteen' },
          { de: 'Dienstag, 9. Juli', en: 'Tuesday, 9 July' },
          { de: '  08:00 - 15:00  Arbeit in den Workshops', en: '  08:00 - 15:00  Work in the workshops' },
          { de: 'Mittwoch, 10. Juli', en: 'Wednesday, 10 July' },
          { de: '  10:00  Präsentation aller Workshops', en: '  10:00  All workshops present their results' },
          { de: '  12:00  Ende', en: '  12:00  End' },
        ],
      },
    },
    {
      name: { de: 'Elternbrief.md', en: 'Letter-to-parents.md' },
      visibility: 'survey_page',
      md: {
        de: `# Liebe Eltern,

an den Projekttagen arbeiten die Schülerinnen und Schüler drei Tage lang in Workshops statt im regulären Unterricht.

- Für den Workshop **Kochen** fällt ein Beitrag von 8 € für Zutaten an.
- Die **Stadtrallye** findet außerhalb des Schulgeländes statt; bitte geben Sie die Einverständniserklärung bis Freitag ab.

Mit freundlichen Grüßen
Ihr Projekttage-Team`,
        en: `# Dear parents,

during the project days, students spend three days in workshops instead of regular lessons.

- The **cooking** workshop asks for €8 towards ingredients.
- The **city rally** takes place outside the school grounds; please hand in the consent form by Friday.

Kind regards,
The project days team`,
      },
    },
    {
      name: { de: 'Raumplan.pdf', en: 'Room-plan.pdf' },
      visibility: 'results',
      pdf: {
        title: { de: 'Raumplan (nur auf der Ergebnisseite)', en: 'Room plan (results page only)' },
        lines: [
          { de: 'Robotik ............ Raum 1.12 (Informatik)', en: 'Robotics ........... Room 1.12 (computer lab)' },
          { de: 'Ein Spiel bauen .... Raum 1.14', en: 'Build a game ....... Room 1.14' },
          { de: 'Kochen ............. Schulküche', en: 'Cooking ............ School kitchen' },
          { de: 'Schülerzeitung ..... Bibliothek', en: 'School newspaper ... Library' },
          { de: 'Theater ............ Aula', en: 'Theatre ............ Assembly hall' },
          { de: 'Stadtrallye ........ Treffpunkt Haupteingang', en: 'City rally ......... Meet at the main entrance' },
          { de: 'Upcycling .......... Werkraum', en: 'Upcycling .......... Workshop room' },
        ],
      },
    },
  ] as DemoFile[],
};

export const DEMO_OPTIONS: DemoOption[] = [
  {
    key: 'A',
    title: { de: 'Robotik mit Lego', en: 'Robotics with Lego' },
    capacity: 3,
    descriptionMd: {
      de: `Wir bauen und programmieren kleine Roboter, die einem Parcours folgen.

- **Leitung:** Herr Okafor
- **Vorwissen:** keines nötig
- Am Mittwoch treten die Roboter gegeneinander an.

{{image}}`,
      en: `We build and program small robots that follow a course.

- **Led by:** Mr Okafor
- **Prior knowledge:** none needed
- On Wednesday the robots compete against each other.

{{image}}`,
    },
    files: [
      { name: { de: 'Roboter.png', en: 'Robot.png' }, visibility: 'both', image: true },
      {
        name: { de: 'Robotik-Materialliste.md', en: 'Robotics-kit-list.md' },
        visibility: 'both',
        md: {
          de: `# Materialliste

| Teil | Anzahl pro Team |
|---|---|
| Lego-Spike-Set | 1 |
| Tablet | 1 |
| Ersatzakku | 2 |

Bitte **keine eigenen Sets** mitbringen.`,
          en: `# Kit list

| Part | Per team |
|---|---|
| Lego Spike kit | 1 |
| Tablet | 1 |
| Spare battery | 2 |

Please **do not bring your own kits**.`,
        },
      },
    ],
  },
  {
    key: 'B',
    title: { de: 'Ein eigenes Spiel programmieren', en: 'Program your own game' },
    capacity: 3,
    descriptionMd: {
      de: `In drei Tagen vom leeren Bildschirm zum spielbaren Jump-'n'-Run – mit [Scratch](https://scratch.mit.edu) oder Python.

**Leitung:** Frau Lindqvist. Die Regeln des Game-Jams stehen im Anhang.`,
      en: `From an empty screen to a playable platformer in three days, with [Scratch](https://scratch.mit.edu) or Python.

**Led by:** Ms Lindqvist. The game jam rules are attached.`,
    },
    files: [
      {
        name: { de: 'Game-Jam-Regeln.pdf', en: 'Game-jam-rules.pdf' },
        visibility: 'both',
        pdf: {
          title: { de: 'Regeln für den Game-Jam', en: 'Game jam rules' },
          lines: [
            { de: '1. Teams aus zwei Personen.', en: '1. Teams of two.' },
            { de: '2. Das Thema wird am Montag um 9 Uhr verraten.', en: '2. The theme is revealed on Monday at 9 am.' },
            { de: '3. Nur selbst gemalte Grafiken oder freie Bilder.', en: '3. Only your own drawings or free images.' },
            { de: '4. Am Mittwoch darf die ganze Schule spielen.', en: '4. On Wednesday the whole school gets to play.' },
          ],
        },
      },
    ],
  },
  {
    key: 'C',
    title: { de: 'Kochen aus aller Welt', en: 'Cooking from around the world' },
    capacity: 3,
    descriptionMd: {
      de: `Jeden Tag ein anderes Land: Wir kochen gemeinsam und essen zusammen zu Mittag.

- **Leitung:** Herr Demir und Frau Rossi
- **Kosten:** 8 € für Zutaten
- Bitte Allergien im Kommentarfeld angeben.`,
      en: `A different country every day: we cook together and have lunch together.

- **Led by:** Mr Demir and Ms Rossi
- **Cost:** €8 for ingredients
- Please mention allergies in the comment field.`,
    },
    files: [
      {
        name: { de: 'Rezeptideen.md', en: 'Recipe-ideas.md' },
        visibility: 'both',
        md: {
          de: `# Rezeptideen

1. **Montag – Italien:** Gnocchi mit Tomatensoße
2. **Dienstag – Libanon:** Falafel und Hummus
3. **Mittwoch – Japan:** Onigiri

*Vegetarisch, auf Wunsch auch vegan.*`,
          en: `# Recipe ideas

1. **Monday – Italy:** gnocchi with tomato sauce
2. **Tuesday – Lebanon:** falafel and hummus
3. **Wednesday – Japan:** onigiri

*Vegetarian, vegan on request.*`,
        },
      },
    ],
  },
  {
    key: 'D',
    title: { de: 'Schülerzeitung: Sonderausgabe', en: 'School newspaper: special issue' },
    capacity: 5,
    descriptionMd: {
      de: `Wir berichten live von den Projekttagen: Interviews, Fotos, Reportagen. Am Mittwoch erscheint die gedruckte Sonderausgabe.

**Leitung:** Frau Nguyen`,
      en: `We report live from the project days: interviews, photos, features. The printed special issue comes out on Wednesday.

**Led by:** Ms Nguyen`,
    },
  },
  {
    key: 'E',
    title: { de: 'Improvisationstheater', en: 'Improv theatre' },
    capacity: 5,
    descriptionMd: {
      de: `Spielen ohne Drehbuch: Wir üben Szenen aus dem Stegreif und zeigen am Mittwoch eine kleine Show.

**Leitung:** Herr Schulte`,
      en: `Acting without a script: we practise scenes on the spot and put on a small show on Wednesday.

**Led by:** Mr Schulte`,
    },
  },
  {
    key: 'H',
    title: { de: 'Besuch der Sternwarte', en: 'Visit to the observatory' },
    capacity: 6,
    withdrawn: true,
    descriptionMd: {
      de: `*Fällt leider aus: Die Sternwarte wird renoviert.* Zurückgezogene Wahlmöglichkeiten sehen die Schülerinnen und Schüler nicht mehr.`,
      en: `*Cancelled, sadly: the observatory is being renovated.* Students no longer see withdrawn options.`,
    },
  },
  {
    key: 'F',
    title: { de: 'Stadtrallye: Geschichte vor der Haustür', en: 'City rally: history on our doorstep' },
    capacity: 5,
    descriptionMd: {
      de: `Mit Karte und Tablet auf Spurensuche in der Altstadt. Die Route steht im Anhang.

- **Leitung:** Frau Hartmann
- Bitte wetterfeste Kleidung mitbringen.`,
      en: `Exploring the old town with a map and a tablet. The route is attached.

- **Led by:** Ms Hartmann
- Please bring clothes for any weather.`,
    },
    files: [
      {
        name: { de: 'Route-Stadtrallye.pdf', en: 'City-rally-route.pdf' },
        visibility: 'both',
        pdf: {
          title: { de: 'Route der Stadtrallye', en: 'City rally route' },
          lines: [
            { de: 'Start: Haupteingang der Schule', en: 'Start: main entrance of the school' },
            { de: 'Station 1: Alter Marktplatz', en: 'Stop 1: Old market square' },
            { de: 'Station 2: Stadtmauer am Nordtor', en: 'Stop 2: City wall at the north gate' },
            { de: 'Station 3: Stadtmuseum', en: 'Stop 3: City museum' },
            { de: 'Ziel: Rathaus, ca. 4 km', en: 'Finish: town hall, about 4 km' },
          ],
        },
      },
    ],
  },
  {
    key: 'G',
    title: { de: 'Upcycling-Werkstatt', en: 'Upcycling workshop' },
    capacity: 6,
    descriptionMd: {
      de: `Aus Altem wird Neues: Taschen aus Fahrradschläuchen, Lampen aus Konservendosen.

**Leitung:** Herr Brandt`,
      en: `Turning old things into new ones: bags from bike inner tubes, lamps from tin cans.

**Led by:** Mr Brandt`,
    },
  },
];

/** In this order they are entered; the order fixes the submission ids and with them MATWA's student numbers. */
export const DEMO_STUDENTS: DemoStudent[] = [
  { name: 'Lena Huber', ranking: ['A', 'C', 'B'], via: 'student' },
  { name: 'Jonas Becker', ranking: ['A', 'C', 'B'], via: 'student' },
  {
    name: 'Amira Haddad',
    ranking: ['A', 'B', 'F'],
    via: 'student',
    comment: { de: 'Wenn möglich zusammen mit Lena Huber.', en: 'Together with Lena Huber, if possible.' },
  },
  {
    name: 'Felix Wagner',
    ranking: ['A', 'F'],
    via: 'student',
    comment: { de: 'Ich habe absichtlich nur zwei Workshops gewählt.', en: 'I picked only two workshops on purpose.' },
  },
  { name: 'Mia Schulz', ranking: ['B', 'F', 'C'], via: 'student' },
  { name: 'Luca Romano', ranking: ['B', 'G', 'C', 'D'], via: 'student' },
  { name: 'Sophie Keller', ranking: ['B', 'E', 'A'], via: 'student' },
  { name: 'Noah Fischer', ranking: ['A', 'C', 'F', 'B'], via: 'student', unlocked: true },
  {
    name: 'Hannah Yilmaz',
    ranking: ['B', 'C', 'D'],
    via: 'student',
    comment: { de: 'Ich habe eine Nussallergie.', en: 'I have a nut allergy.' },
  },
  {
    name: 'Elias Braun',
    ranking: ['C', 'D'],
    via: 'student',
    comment: { de: 'Ich schreibe schon für den Schulblog.', en: 'I already write for the school blog.' },
  },
  { name: 'Emilia Nowak', ranking: ['E', 'B'], via: 'student' },
  { name: 'Paul Richter', ranking: ['F', 'C'], via: 'student' },
  { name: 'Zeynep Arslan', ranking: ['F', 'G', 'C', 'A'], via: 'student' },
  { name: 'Leon Hoffmann', ranking: ['A', 'G', 'F', 'B'], via: 'student' },
  { name: 'Clara Schmid', ranking: ['B', 'A', 'C', 'E'], via: 'student' },
  {
    name: 'Ben Krüger',
    ranking: ['G', 'C', 'B', 'F'],
    via: 'student',
    comment: { de: 'Ich kann alte Fahrradschläuche mitbringen.', en: 'I can bring old bike inner tubes.' },
  },
  { name: 'Ida Lehmann', ranking: ['A', 'C', 'G', 'B'], via: 'student' },
  { name: 'Mats Petersen', ranking: ['C', 'A'], via: 'student' },
  { name: 'Nora Jovanović', ranking: ['A', 'E', 'C', 'F'], via: 'student' },
  { name: 'Finn Wolf', ranking: ['C', 'B', 'F'], via: 'student' },
  { name: 'Lina Popescu', ranking: ['A', 'C', 'E', 'D'], via: 'student' },
  { name: 'Tim Schäfer', ranking: ['A', 'C', 'D'], via: 'student', unlocked: true },
  // Paper forms, entered by the teacher with the answer import.
  { name: 'Marie Weber', ranking: ['A', 'C', 'B', 'E'], via: 'import' },
  { name: 'David Kowalski', ranking: ['A', 'C', 'B', 'E'], via: 'import' },
  { name: 'Aylin Demir', ranking: ['B', 'A', 'G'], via: 'import' },
  { name: 'Jakob Bauer', ranking: ['G', 'C', 'D'], via: 'import' },
  {
    name: 'Sara Costa',
    ranking: ['A', 'F', 'D'],
    via: 'import',
    comment: { de: 'Auf Papier abgegeben.', en: 'Handed in on paper.' },
  },
  { name: 'Moritz Zimmermann', ranking: ['A', 'B', 'G', 'D'], via: 'import' },
];

/** Order in which the stored MATWA results are saved; the dashboard lists the newest first. */
export const DEMO_ALGORITHMS = [
  'Stable (Student Optimal)',
  'Stable (Lecturer Optimal)',
  'Generous (1-sided preferences)',
  'Cost-Optimal (1-sided preferences)',
  'Greedy (1-sided preferences)',
] as const;
/** The teacher's own adjustment is based on this result. */
export const DEMO_MANUAL_BASE = 'Greedy (1-sided preferences)';

/** Rankings as MATWA sees them: active options in display order, students in entry order (ids 1..n). */
export function demoInstanceInput(seed = DEMO_SEED) {
  const active = DEMO_OPTIONS.filter((o) => !o.withdrawn);
  const projects = active.map((o, i) => ({ projectId: i + 1, capacity: o.capacity }));
  const idOf = new Map(active.map((o, i) => [o.key, i + 1]));
  const students = DEMO_STUDENTS.map((s, i) => ({ submissionId: i + 1, ranking: s.ranking.map((k) => idOf.get(k)!) }));
  return { projects, students, seed };
}
