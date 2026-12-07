/** Höchstzahl Dateien pro Ablage, damit ein versehentlich gezogener Riesenordner den Browser nicht lahmlegt. */
export const DROP_MAX_FILES = 2000;

export interface DroppedFile {
  file: File;
  /** Pfad relativ zum Zielordner, z. B. "maps/de_dust.bsp" */
  name: string;
}

function readEntries(reader: FileSystemDirectoryReader): Promise<FileSystemEntry[]> {
  return new Promise((resolve, reject) => reader.readEntries(resolve, reject));
}

function entryFile(entry: FileSystemFileEntry): Promise<File> {
  return new Promise((resolve, reject) => entry.file(resolve, reject));
}

/**
 * Liest abgelegte Dateien und Ordner (rekursiv). Liefert `truncated`, wenn mehr als DROP_MAX_FILES
 * Dateien abgelegt wurden.
 */
export async function collectDropped(
  transfer: DataTransfer,
): Promise<{ files: DroppedFile[]; truncated: boolean }> {
  const files: DroppedFile[] = [];
  let truncated = false;
  const entries = [...transfer.items]
    .filter((item) => item.kind === "file")
    .map((item) => item.webkitGetAsEntry())
    .filter((entry): entry is FileSystemEntry => entry !== null);

  if (entries.length === 0) {
    for (const file of transfer.files) {
      files.push({ file, name: file.name });
    }
    return { files: files.slice(0, DROP_MAX_FILES), truncated: files.length > DROP_MAX_FILES };
  }

  const walk = async (entry: FileSystemEntry, prefix: string): Promise<void> => {
    if (files.length >= DROP_MAX_FILES) {
      truncated = true;
      return;
    }
    const name = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isFile) {
      files.push({ file: await entryFile(entry as FileSystemFileEntry), name });
      return;
    }
    if (entry.isDirectory) {
      const reader = (entry as FileSystemDirectoryEntry).createReader();
      // readEntries liefert Ordnerinhalte in Blöcken, bis ein leerer Block kommt
      for (;;) {
        const batch = await readEntries(reader);
        if (batch.length === 0) {
          break;
        }
        for (const child of batch) {
          await walk(child, name);
        }
      }
    }
  };
  for (const entry of entries) {
    await walk(entry, "");
  }
  return { files, truncated };
}

/** Dateien aus einem <input type="file"> (mit webkitdirectory inklusive relativem Pfad). */
export function collectInput(list: FileList): DroppedFile[] {
  return [...list]
    .slice(0, DROP_MAX_FILES)
    .map((file) => ({ file, name: file.webkitRelativePath !== "" ? file.webkitRelativePath : file.name }));
}
