// A standalone CODE marker cannot consume the next element's closing marker.
export const INLINE_MARKER = /<<<WUF_TAG_(\d+)>>>(?:((?:(?!<<<WUF_(?:TAG|END)_\d+>>>)[\s\S])*)<<<WUF_END_\1>>>)?/gu;
