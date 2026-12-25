/**
 * Tìm kiếm theo từ khóa dùng chung cho BaseRepository và các báo cáo.
 *
 * - Tách từ khóa thành các từ theo khoảng trắng, dấu phẩy, hai chấm, chấm phẩy
 *   và dấu gạch ngang đứng riêng ("ra-di-o" là 1 từ, "ra - di - o" là 3 từ).
 * - Một trường khớp khi chứa đủ mọi từ, theo đúng thứ tự đã nhập, không phân
 *   biệt hoa thường và dấu tiếng Việt.
 *   VD "Ty bo 47cm" khớp "Ty chống ca bô 47cm", còn "bo ty" thì không.
 */
export const splitSearchWords = (keyword?: string | null): string[] =>
  String(keyword ?? "")
    .normalize("NFC")
    .split(/[\s,:;]+/)
    .map((word) => word.replace(/^[-–—]+|[-–—]+$/g, ""))
    .filter(Boolean);

/** "Ty bo 47cm" → "%Ty%bo%47cm%"; null khi từ khóa không có từ nào. */
export const buildSearchPattern = (keyword?: string | null): string | null => {
  const words = splitSearchWords(keyword).map((word) =>
    word.replace(/[\\%_]/g, "\\$&"),
  );
  return words.length ? `%${words.join("%")}%` : null;
};

/**
 * Điều kiện SQL so khớp một hoặc nhiều trường với pattern của buildSearchPattern.
 * @param fields Biểu thức cột do server khai báo, không nhận từ client
 * @param param Placeholder chứa pattern, VD ":keyword" hoặc "$5"
 */
export const searchCondition = (fields: string[], param: string): string =>
  `(${fields
    .map(
      (field) =>
        `unaccent(LOWER(CAST(${field} AS TEXT))) LIKE unaccent(LOWER(${param}))`,
    )
    .join(" OR ")})`;
