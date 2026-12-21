/** Keeping the end of what a child process or a browser page prints. */

/** How much of what a child prints an outcome keeps, from the end. */
const OUTPUT_TAIL_BYTES = 16 * 1024;

/** Keeps the end of what a child prints, as the text each stream decodes to. */
export class OutputTail {
  #kept = "";

  /** The last {@link OUTPUT_TAIL_BYTES} bytes kept, cut forward to a character boundary. */
  text(): string {
    const kept = Buffer.from(this.#kept, "utf8");
    let start = Math.max(0, kept.length - OUTPUT_TAIL_BYTES);
    // A UTF-8 continuation byte is 0b10xxxxxx; the cut moves past the rest of a split character.
    while (start > 0 && ((kept[start] ?? 0) & 0xc0) === 0x80) start += 1;
    return kept.toString("utf8", start);
  }

  /**
   * Keeps what a stream decoded, dropping the units before the last {@link OUTPUT_TAIL_BYTES}.
   *
   * The drop only bounds the memory a loud child holds. Each UTF-16 unit of decoded text takes at
   * least one UTF-8 byte, so the units kept hold every byte {@link OutputTail.text} returns. A
   * surrogate pair the drop splits falls before that method's own cut.
   *
   * @param text - What the stream decoded since the last call.
   */
  add(text: string): void {
    this.#kept = (this.#kept + text).slice(-OUTPUT_TAIL_BYTES);
  }
}
