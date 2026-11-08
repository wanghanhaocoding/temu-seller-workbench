import fs from 'node:fs';
export function openAsar(p) {
  const fd = fs.openSync(p, 'r');
  const b = Buffer.alloc(16);
  fs.readSync(fd, b, 0, 16, 0);
  const headerSize = b.readUInt32LE(4);
  const strSize = b.readUInt32LE(12);
  const hb = Buffer.alloc(strSize);
  fs.readSync(fd, hb, 0, strSize, 16);
  const header = JSON.parse(hb.toString('utf8'));
  const dataOffset = 8 + headerSize;
  const read = (rel) => {
    let node = header;
    for (const seg of rel.split('/').filter(Boolean)) {
      node = node?.files?.[seg];
      if (!node) return null;
    }
    if (!node || node.size === undefined) return null;
    const buf = Buffer.alloc(node.size);
    fs.readSync(fd, buf, 0, node.size, dataOffset + Number(node.offset));
    return buf;
  };
  const walk = (node, prefix, out) => {
    for (const [name, child] of Object.entries(node.files ?? {})) {
      const rel = prefix ? prefix + '/' + name : name;
      if (child.files) walk(child, rel, out);
      else out.push({ path: rel, size: child.size });
    }
    return out;
  };
  return { header, read, list: () => walk(header, '', []), close: () => fs.closeSync(fd) };
}
