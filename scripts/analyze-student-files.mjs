import xlsx from "xlsx";
import path from "path";
import { fileURLToPath } from "url";
import fs from "fs";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const projectRoot = path.resolve(__dirname, "..");

const files = [
  "LLM_Student_Data.xlsx",
  "Student data Ballb.xlsx",
  "Student_Data_llb.xlsx",
];

for (const file of files) {
  const filePath = path.join(projectRoot, file);

  console.log("\n" + "=".repeat(80));
  console.log(`FILE: ${file}`);
  console.log("=".repeat(80));

  if (!fs.existsSync(filePath)) {
    console.error(`ERROR: File not found: ${filePath}`);
    continue;
  }

  try {
    const workbook = xlsx.readFile(filePath, {
      cellDates: true,
    });

    console.log("Sheets:", workbook.SheetNames);

    const sheet = workbook.Sheets[workbook.SheetNames[0]];

    const rows = xlsx.utils.sheet_to_json(sheet, {
      defval: null,
    });

    const nonEmptyRows = rows.filter((row) =>
      Object.values(row).some(
        (value) =>
          value !== null &&
          value !== undefined &&
          String(value).trim() !== ""
      )
    );

    console.log("\nColumns:");
    console.log(Object.keys(rows[0] || {}));

    console.log("\nTotal parsed rows:", rows.length);
    console.log("Non-empty rows:", nonEmptyRows.length);

    console.log("\nFirst two non-empty records:");
    console.dir(nonEmptyRows.slice(0, 2), {
      depth: null,
      colors: true,
    });

    // Report repeated email addresses for review.
    const emailColumn = Object.keys(rows[0] || {}).find(
      (key) => key.trim().toLowerCase() === "email"
    );

    if (emailColumn) {
      const emailCounts = new Map();

      for (const row of nonEmptyRows) {
        const email = String(row[emailColumn] ?? "")
          .trim()
          .toLowerCase();

        if (email) {
          emailCounts.set(
            email,
            (emailCounts.get(email) || 0) + 1
          );
        }
      }

      const duplicates = [...emailCounts.entries()].filter(
        ([, count]) => count > 1
      );

      console.log("\nRepeated email addresses:", duplicates.length);
    }
  } catch (error) {
    console.error(`ERROR reading ${file}:`, error.message);
  }
}

console.log("\nAnalysis complete.");
