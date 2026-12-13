import { readFile, writeFile } from "node:fs/promises";
import { exec } from "node:child_process";
import { promisify } from "node:util";

const execAsync = promisify(exec);

interface SoundEntry {
  name: string;
  type?: string;
  stream?: boolean;
  volume?: number;
  weight?: number;
}

interface SoundDefinition {
  replace?: boolean;
  sounds: SoundEntry[];
}

interface SoundsJson {
  [key: string]: SoundDefinition;
}

interface LangJson {
  [key: string]: string;
}

function soundPathToLangKey(soundPath: string): string {
  // Convert "music/game/nether/ballad_of_the_cats" to "music.game.nether.ballad_of_the_cats"
  return soundPath.replace(/\//g, ".");
}

function getSoundName(soundPath: string, langData: LangJson): string {
  const langKey = soundPathToLangKey(soundPath);
  return langData[langKey] || soundPath;
}

function extractTracks(sounds: SoundsJson, prefix: string): Set<string> {
  const tracks = new Set<string>();

  for (const [key, definition] of Object.entries(sounds)) {
    if (key.startsWith(prefix)) {
      for (const sound of definition.sounds) {
        if (sound.name && !sound.type) {
          tracks.add(sound.name);
        }
      }
    }
  }

  return tracks;
}

function extractOverworldTracks(sounds: SoundsJson): Set<string> {
  const tracks = new Set<string>();

  for (const [key, definition] of Object.entries(sounds)) {
    if (key.startsWith("music.overworld.") || key === "music.game") {
      for (const sound of definition.sounds) {
        if (sound.name && !sound.type) {
          tracks.add(sound.name);
        }
      }
    }
  }

  return tracks;
}

interface TrackChanges {
  overworld: string[];
  nether: string[];
}

function diffTracks(from: SoundsJson, to: SoundsJson): TrackChanges {
  const fromOverworld = extractOverworldTracks(from);
  const fromNether = extractTracks(from, "music.nether.");
  return {
    overworld: [...extractOverworldTracks(to)].filter((track) => !fromOverworld.has(track)).sort(),
    nether: [...extractTracks(to, "music.nether.")].filter((track) => !fromNether.has(track)).sort(),
  };
}

function formatSection(heading: string, changes: TrackChanges, langData: LangJson): string[] {
  if (changes.overworld.length === 0 && changes.nether.length === 0) {
    return [];
  }
  const lines = [`### ${heading}`, ""];
  for (const [dimension, tracks] of [
    ["Overworld", changes.overworld],
    ["Nether", changes.nether],
  ] as const) {
    if (tracks.length > 0) {
      lines.push(`- ${dimension}`, ...tracks.map((track) => `  - ${getSoundName(track, langData)}`));
    }
  }
  lines.push("");
  return lines;
}

async function updateChangelog() {
  let oldSounds: SoundsJson = {};
  try {
    const { stdout } = await execAsync(
      "git show HEAD:pack/assets/minecraft/sounds.json",
    );
    oldSounds = JSON.parse(stdout);
  } catch (err) {
    console.log("No previous sounds.json found in git, treating as empty");
  }

  const newSounds: SoundsJson = JSON.parse(
    await readFile("pack/assets/minecraft/sounds.json", "utf-8"),
  );
  const langData: LangJson = JSON.parse(
    await readFile("mojang/en_us.json", "utf-8"),
  );
  const { id: gameVersion } = JSON.parse(
    await readFile("mojang/version.json", "utf-8"),
  ) as { id: string };

  const added = diffTracks(oldSounds, newSounds);
  const removed = diffTracks(newSounds, oldSounds);
  const sections = [
    ...formatSection("Added", added, langData),
    ...formatSection("Removed", removed, langData),
  ];

  if (sections.length === 0) {
    console.log("sounds.json changed, but no tracks were added or removed");
    await writeFile(
      "pr-body.md",
      [
        `Automatic update for sounds.json from Minecraft ${gameVersion}.`,
        "",
        "No tracks were added or removed, so the changelog and version weren't updated. Check the diff to see what changed.",
        "",
      ].join("\n"),
    );
    return;
  }

  let changelog = await readFile("CHANGELOG.md", "utf-8");

  const versionMatch = changelog.match(/## v(\d+)\.(\d+)\.(\d+) - /);
  if (!versionMatch) {
    throw new Error("Could not find version in CHANGELOG.md");
  }
  const newVersion = `${parseInt(versionMatch[1])}.${parseInt(versionMatch[2]) + 1}.0`;
  const today = new Date().toISOString().split("T")[0];

  const unreleasedMatch = changelog.match(/## Unreleased - DATE\n+/);
  if (!unreleasedMatch) {
    throw new Error("Could not find Unreleased section in CHANGELOG.md");
  }
  const insertIndex = unreleasedMatch.index! + unreleasedMatch[0].length;
  changelog =
    changelog.slice(0, insertIndex) +
    [`## v${newVersion} - ${today}`, "", ...sections, ""].join("\n") +
    changelog.slice(insertIndex);
  await writeFile("CHANGELOG.md", changelog);

  await writeFile(
    "pr-body.md",
    [
      `Automatic update for sounds.json from Minecraft ${gameVersion}.`,
      "",
      ...sections,
      `To release, run the [deploy workflow](https://github.com/SecretOnline/fairly-balanced-music/actions/workflows/deploy.yml) with version \`${newVersion}\` and game versions \`${gameVersion}\`.`,
      "",
    ].join("\n"),
  );

  console.log(`Updated CHANGELOG.md for v${newVersion}:`);
  console.log(`- Added ${added.overworld.length} overworld and ${added.nether.length} nether tracks`);
  console.log(`- Removed ${removed.overworld.length} overworld and ${removed.nether.length} nether tracks`);
}

updateChangelog().catch((err) => {
  console.error(err);
  process.exit(1);
});
