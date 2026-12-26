import dns from "dns";
import fs from "fs/promises";
import http from "http";
import https from "https";
import net from "net";
import path from "path";
import sharp from "sharp";
import { v4 as uuidv4 } from "uuid";

const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
const REQUEST_TIMEOUT_MS = 15_000;
const MAX_REDIRECTS = 3;
const IMAGE_FORMATS: Record<string, { extension: string; mimetype: string }> = {
  jpeg: { extension: "jpg", mimetype: "image/jpeg" },
  png: { extension: "png", mimetype: "image/png" },
  webp: { extension: "webp", mimetype: "image/webp" },
  gif: { extension: "gif", mimetype: "image/gif" },
};

/**
 * Link ảnh do người dùng nhập nên không được trỏ vào mạng nội bộ của server
 * (localhost, LAN, metadata của cloud...).
 */
const blockedAddresses = new net.BlockList();
(
  [
    ["0.0.0.0", 8],
    ["10.0.0.0", 8],
    ["100.64.0.0", 10],
    ["127.0.0.0", 8],
    ["169.254.0.0", 16],
    ["172.16.0.0", 12],
    ["192.0.0.0", 24],
    ["192.168.0.0", 16],
    ["198.18.0.0", 15],
    ["224.0.0.0", 3],
  ] as const
).forEach(([address, prefix]) =>
  blockedAddresses.addSubnet(address, prefix, "ipv4"),
);
(
  [
    ["::", 96],
    ["2002::", 16],
    ["64:ff9b::", 96],
    ["fc00::", 7],
    ["fe80::", 10],
    ["ff00::", 8],
  ] as const
).forEach(([address, prefix]) =>
  blockedAddresses.addSubnet(address, prefix, "ipv6"),
);

export const isBlockedAddress = (address: string): boolean => {
  const mapped = address.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/i)?.[1];
  const target = mapped || address;
  const family = net.isIP(target);
  // IPv4 bọc trong IPv6 viết dạng hex không xuất hiện trong link ảnh hợp lệ.
  if (!family || /^::ffff:/i.test(target)) return true;
  return blockedAddresses.check(target, family === 4 ? "ipv4" : "ipv6");
};

/** Kiểm tra ngay tại bước phân giải DNS để IP được kết nối đúng là IP đã kiểm tra. */
const safeLookup: net.LookupFunction = (hostname, options, callback) => {
  dns.lookup(hostname, { ...options, all: true }, (error, addresses) => {
    if (error) return callback(error, "", 0);
    if (!addresses.length || addresses.some((a) => isBlockedAddress(a.address)))
      return callback(new Error("địa chỉ không được phép truy cập"), "", 0);
    if (options.all) return (callback as any)(null, addresses);
    callback(null, addresses[0].address, addresses[0].family);
  });
};

const fetchImage = (link: string, redirects = 0): Promise<Buffer> =>
  new Promise((resolve, reject) => {
    let url: URL;
    try {
      url = new URL(link);
    } catch {
      return reject(new Error("link không hợp lệ"));
    }
    if (!["http:", "https:"].includes(url.protocol))
      return reject(new Error("link phải bắt đầu bằng http:// hoặc https://"));
    const host = url.hostname.replace(/^\[|\]$/g, "");
    if (net.isIP(host) && isBlockedAddress(host))
      return reject(new Error("địa chỉ không được phép truy cập"));

    const client = url.protocol === "https:" ? https : http;
    const request = client.get(
      url,
      {
        lookup: safeLookup,
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        headers: { "User-Agent": "Mozilla/5.0", Accept: "image/*" },
      },
      (response) => {
        const status = response.statusCode || 0;
        if (status >= 300 && status < 400 && response.headers.location) {
          response.resume();
          if (redirects >= MAX_REDIRECTS)
            return reject(new Error("link chuyển hướng quá nhiều lần"));
          let next: string;
          try {
            next = new URL(response.headers.location, url).toString();
          } catch {
            return reject(new Error("link chuyển hướng không hợp lệ"));
          }
          return resolve(fetchImage(next, redirects + 1));
        }
        if (status !== 200) {
          response.resume();
          return reject(new Error(`máy chủ trả về mã ${status}`));
        }
        const chunks: Buffer[] = [];
        let size = 0;
        response.on("data", (chunk: Buffer) => {
          size += chunk.length;
          if (size > MAX_IMAGE_BYTES)
            return request.destroy(new Error("ảnh vượt quá 10MB"));
          chunks.push(chunk);
        });
        response.on("end", () => resolve(Buffer.concat(chunks)));
        response.on("error", reject);
      },
    );
    request.on("error", (error: any) =>
      reject(
        ["AbortError", "TimeoutError"].includes(error?.name)
          ? new Error("quá thời gian tải ảnh")
          : error,
      ),
    );
  });

/** File tạm theo dạng multer để dùng lại FileService.uploadMultiple. */
export type TempImage = Pick<
  Express.Multer.File,
  "path" | "filename" | "originalname" | "mimetype" | "size"
>;

/** Kiểm tra nội dung thực sự là ảnh rồi lưu vào thư mục tạm. */
export const saveTempImage = async (
  buffer: Buffer,
  originalName: string,
): Promise<TempImage> => {
  const metadata = await sharp(buffer)
    .metadata()
    .catch(() => null);
  const format = IMAGE_FORMATS[metadata?.format || ""];
  if (!format) throw new Error("nội dung không phải ảnh JPG, PNG, WEBP hoặc GIF");

  const directory = path.join("uploads", "temp");
  await fs.mkdir(directory, { recursive: true });
  const filename = `${uuidv4()}.${format.extension}`;
  const filePath = path.join(directory, filename);
  await fs.writeFile(filePath, buffer);
  return {
    path: filePath,
    filename,
    originalname: path.basename(originalName).slice(0, 200) || filename,
    mimetype: format.mimetype,
    size: buffer.length,
  };
};

export const downloadImage = async (link: string): Promise<TempImage> => {
  const buffer = await fetchImage(link);
  return saveTempImage(buffer, new URL(link).pathname);
};
