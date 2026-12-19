export function shoppingTripLink(id: string) {
  const list = /^shopping-(?:task|event)-([a-f0-9]{64})$/.exec(id)?.[1];
  return list ? '/shopping/agent?list=' + list : null;
}
