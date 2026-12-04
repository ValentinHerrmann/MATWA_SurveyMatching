import { api, uploadImage } from './api';
import { uuidFromUrl } from './markdownImages';

/**
 * The images pasted into one Markdown editor while it is open. They are uploaded at once (so they show up in
 * the preview); `assign` hands them to an option created afterwards, `drop` deletes the ones the saved text
 * does not use, so cancelled edits do not use up the file quota or show up as attachments.
 */
export class ImageSession {
  private uploads: Promise<string | null>[] = [];

  constructor(
    private readonly slug: string,
    private readonly projectId: () => number | null = () => null,
  ) {}

  upload = (file: File): Promise<string> => {
    const p = uploadImage(this.slug, file, this.projectId());
    this.uploads.push(p.catch(() => null));
    return p;
  };

  private async uuids(): Promise<{ url: string; uuid: string }[]> {
    const urls = await Promise.all(this.uploads);
    return urls.flatMap((url) => {
      const uuid = url ? uuidFromUrl(url) : null;
      return url && uuid ? [{ url, uuid }] : [];
    });
  }

  /** Moves the images used in `md` that were uploaded before the option existed to that option. */
  async assign(projectId: number, md: string): Promise<void> {
    for (const { url, uuid } of await this.uuids()) {
      if (md.includes(url)) await api.patch(`/api/admin/${this.slug}/files/${uuid}`, { projectId }).catch(() => {});
    }
  }

  /** Deletes the uploads `keep` does not use and forgets all of them. Returns true if something was deleted. */
  async drop(keep: string): Promise<boolean> {
    const list = await this.uuids();
    this.uploads = [];
    let removed = false;
    for (const { url, uuid } of list) {
      if (keep.includes(url)) continue;
      await api.del(`/api/admin/${this.slug}/files/${uuid}`).catch(() => {});
      removed = true;
    }
    return removed;
  }
}
