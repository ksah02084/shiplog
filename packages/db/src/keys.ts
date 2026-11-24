/** `lower(owner)/lower(name)`, the key of "one active run per requested name". */
export function requestedKey(owner: string, name: string): string {
  return `${owner.toLowerCase()}/${name.toLowerCase()}`;
}
