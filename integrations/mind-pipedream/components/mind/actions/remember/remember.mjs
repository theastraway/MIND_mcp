import app from "../../mind.app.mjs";
import {
  cleanTags, pickString,
} from "../../common/utils.mjs";

export default {
  key: "mind-remember",
  name: "Remember",
  description: "Save a new private entry to the connected MIND knowledge graph so later queries can find it."
    + " Use it to record facts, decisions, outcomes, meeting notes or research. Entries are private: nothing is posted publicly."
    + " Put the subject's name in the first sentence and include concrete dates, IDs and numbers, e.g. `Acme renewal: signed 2026-12-09 for 24 months at $4,800/yr, owner Jane Doe.`."
    + " Use **Query Memory** first to check whether the fact is already recorded."
    + " Returns the created entry, including `entry_id`."
    + " [See the documentation](https://www.m-i-n-d.ai/mcp.html)",
  version: "0.0.1",
  type: "action",
  ai: "optimized",
  annotations: {
    destructiveHint: false,
    openWorldHint: true,
    readOnlyHint: false,
  },
  props: {
    app,
    content: {
      type: "string",
      label: "Content",
      description: "What to remember, e.g. `Acme renewal: signed 2026-12-09 for 24 months, owner Jane Doe.` Name the person, project or thing in the first sentence so it is easy to find later.",
    },
    title: {
      type: "string",
      label: "Title",
      description: "Plain-language title, e.g. `Acme renewal signed`. MIND generates one if left empty.",
      optional: true,
    },
    tags: {
      type: "string[]",
      label: "Tags",
      description: "Optional tags for the entry, e.g. `[\"meeting\", \"decision\"]`.",
      optional: true,
    },
    folder: {
      type: "string",
      label: "Folder",
      description: "Optional folder name or `Parent/Child` path to file the entry in, e.g. `Clients/Acme`. MIND files the entry automatically if left empty.",
      optional: true,
    },
  },
  async run({ $ }) {
    const response = await this.app.createEntry({
      $,
      data: {
        content: this.content,
        title: this.title || undefined,
        tags: cleanTags(this.tags),
        folder: this.folder || undefined,
      },
    });
    const entryId = pickString(response, [
      "entry_id",
      "id",
      "item_id",
    ]);
    $.export("$summary", entryId
      ? `Saved entry ${entryId}`
      : "Saved entry");
    return {
      ...response,
      entry_id: entryId ?? null,
    };
  },
};
