/** Resolves `scrollTo.key` against `Children.toArray` keys (`".$id"`, `".2:$id"`, `"prefix/.$id"`). */
export function resolveScrollPageAnchorKey(
  blockKeys: ReadonlyArray<string>,
  targetKey: string,
): string {
  const direct = `.$${targetKey}`;
  if (blockKeys.includes(direct)) return direct;
  if (blockKeys.includes(targetKey)) return targetKey;
  const nestedSuffix = `:$${targetKey}`;
  const fragmentSuffix = `/.$${targetKey}`;
  const match = blockKeys.find((key) => key.endsWith(nestedSuffix) || key.endsWith(fragmentSuffix));
  return match ?? direct;
}
