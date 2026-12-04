import { api, uploadImage, type ApiError } from './api';
import { blobUrls, removeImages, replaceUrls, uuidFromUrl } from './markdownImages';

/**
 * The images pasted into one Markdown editor while it is open.
 * - For something that exists (`projectId()` is a number, or a survey-level editor without `holdUntilSaved`), each
 *   image is uploaded at once, so it shows up in the preview; `drop` deletes the ones the saved text does not use.
 * - For an option that does not exist yet, images are held locally (blob: URLs) and uploaded by `commit` once it is
 *   created, so they never exist as survey-wide files in between.
 */
export class ImageSession {
  private uploads: Promise<string | null>[] = [];
  private held = new Map<string, File>();

  constructor(
    private readonly slug: string,
    private readonly projectId: () => number | null = () => null,
    private readonly holdUntilSaved = false,
  ) {}

  upload = (file: File): Promise<string> => {
    const pid = this.projectId();
    if (this.holdUntilSaved && pid === null) {
      const url = URL.createObjectURL(file);
      this.held.set(url, file);
      return Promise.resolve(url);
    }
    const p = uploadImage(this.slug, file, pid);
    this.uploads.push(p.catch(() => null));
    return p;
  };

  /** The text as it can be stored before `commit`: without the locally held images. */
  static withoutHeld(md: string): string {
    return removeImages(md, blobUrls(md));
  }

  /**
   * Uploads the held images that `md` still uses to the now existing option. Returns the text with their links;
   * images that could not be uploaded are left out and reported.
   */
  async commit(projectId: number, md: string): Promise<{ md: string; failed: { name: string; code: string }[] }> {
    const map = new Map<string, string>();
    const failed: { name: string; code: string }[] = [];
    for (const url of blobUrls(md)) {
      const file = this.held.get(url);
      if (!file) continue;
      try {
        map.set(url, await uploadImage(this.slug, file, projectId));
      } catch (e) {
        failed.push({ name: file.name, code: (e as ApiError).code ?? 'INTERNAL' });
      }
    }
    this.release();
    return { md: ImageSession.withoutHeld(replaceUrls(md, map)), failed };
  }

  private release() {
    for (const url of this.held.keys()) URL.revokeObjectURL(url);
    this.held.clear();
  }

  /** Deletes the uploads `keep` does not use and forgets all images. Returns true if something was deleted. */
  async drop(keep: string): Promise<boolean> {
    this.release();
    const urls = await Promise.all(this.uploads);
    this.uploads = [];
    let removed = false;
    for (const url of urls) {
      const uuid = url ? uuidFromUrl(url) : null;
      if (!url || !uuid || keep.includes(url)) continue;
      await api.del(`/api/admin/${this.slug}/files/${uuid}`).catch(() => {});
      removed = true;
    }
    return removed;
  }
}
