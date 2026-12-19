
import mongoose from "mongoose";
import dotenv from "dotenv";
import xlsx from "xlsx";
import path from "path";
import { fileURLToPath } from "url";
import Student from "../models/studentModel.js";

dotenv.config({
  path: path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    "../.env"
  ),
});

const ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  ".."
);

const COMMIT = process.argv.includes("--commit");

const FILES = [
  {
    file: "LLM_Student_Data.xlsx",
    program: "LL.M. (2 Years)",
  },
  {
    file: "Student data Ballb.xlsx",
    program: "B.A. LL.B. (5 Years)",
  },
  {
    file: "Student_Data_llb.xlsx",
    program: "LL.B. (3 Years)",
  },
];

const clean = (value) => {
  if (value === null || value === undefined) return undefined;

  const result = String(value).trim();
  return result || undefined;
};

const normalize = (value) =>
  String(value ?? "").trim().toLowerCase();

function readRecords() {
  const records = [];

  for (const source of FILES) {
    const filePath = path.join(ROOT, source.file);
    const workbook = xlsx.readFile(filePath, {
      cellDates: true,
    });

    const sheet = workbook.Sheets[workbook.SheetNames[0]];
    const rows = xlsx.utils.sheet_to_json(sheet, {
      defval: null,
    });

    let count = 0;

    for (const row of rows) {
      const firstName = clean(row["First Name"]);
      const lastName = clean(row["Last Name"]);

      if (!firstName || !lastName) continue;

      const program = clean(row["Program"]) || source.program;
      const batchName = clean(row["Batch"]);

      if (!batchName) {
        console.warn(
          `[SKIP] Missing batch: ${firstName} ${lastName}`
        );
        continue;
      }

      const email = clean(row["Email"]);

      const student = {
        studentDetails: {
          firstName,
          middleName: clean(row["Middle Name"]),
          lastName,
          emailAddress: email?.toLowerCase(),
          studentMobileNumber: clean(row["Student Phone"]),
          dateOfBirth: clean(row["Date of Birth"]),
          bloodGroup: clean(row["Blood Group"]),
          caste: clean(row["Caste"]),
          casteCategory: clean(row["Caste Category"]),
          aadharCardNumber: clean(row["Aadhar Number"]),
          prnNumber: clean(row["PRN Number"]),
          abcNumber: clean(row["ABC ID"]),
          grNumber: clean(row["GR Number"]),
          capApplicationId: clean(row["CAP Application ID"]),
          address: clean(row["Address"]),
        },

        academicDetails: {
          program,
          batch: {
            name: batchName,
          },
          rollNumber: clean(row["Roll Number"]),
          registerNumber: clean(row["PRN Number"]),
        },

        status: ["active", "inactive", "graduated"].includes(
          normalize(row["Status"])
        )
          ? normalize(row["Status"])
          : "active",
      };

      records.push({
        student,
        source: source.file,
      });

      count++;
    }

    console.log(`${source.file}: ${count} valid records`);
  }

  return records;
}

function studentKey(student) {
  const details = student.studentDetails;
  const academic = student.academicDetails;

  // Use several fields together. A shared email alone must not
  // cause two potentially different students to be merged.
  return [
    normalize(details.firstName),
    normalize(details.middleName),
    normalize(details.lastName),
    normalize(details.emailAddress),
    normalize(academic.program),
    normalize(academic.batch?.name),
  ].join("|");
}

async function main() {
  const mongoUri =
    process.env.MONGO_DB_URI || process.env.MONGODB_URI;

  if (!mongoUri) {
    throw new Error("MONGO_DB_URI is missing from .env");
  }

  await mongoose.connect(mongoUri);
  console.log("Connected to MongoDB");

  const records = readRecords();

  console.log(`\nTotal valid rows: ${records.length}`);

  const keys = records.map(({ student }) => studentKey(student));
  const keySet = new Set();
  const unique = [];
  let repeatedInFiles = 0;

  for (let i = 0; i < records.length; i++) {
    if (keySet.has(keys[i])) {
      repeatedInFiles++;
      console.log(
        `[DUPLICATE IN FILES] ${records[i].student.studentDetails.firstName} ` +
        `${records[i].student.studentDetails.lastName}`
      );
      continue;
    }

    keySet.add(keys[i]);
    unique.push(records[i]);
  }

  // Check existing records by their actual identifying fields.
  const existing = await Student.find({
    $or: unique.map(({ student }) => {
      const d = student.studentDetails;
      const a = student.academicDetails;

      return {
        "studentDetails.firstName": d.firstName,
        "studentDetails.lastName": d.lastName,
        "academicDetails.program": a.program,
        "academicDetails.batch.name": a.batch.name,
        ...(d.emailAddress
          ? { "studentDetails.emailAddress": d.emailAddress }
          : {}),
      };
    }),
  })
    .select(
      "studentDetails.firstName studentDetails.lastName " +
      "studentDetails.emailAddress academicDetails.program " +
      "academicDetails.batch.name"
    )
    .lean();

  const existingKeys = new Set(existing.map(studentKey));

  const toInsert = unique.filter(
    ({ student }) => !existingKeys.has(studentKey(student))
  );

  console.log(`Repeated rows within files: ${repeatedInFiles}`);
  console.log(`Already in database: ${unique.length - toInsert.length}`);
  console.log(`New records: ${toInsert.length}`);

  if (!COMMIT) {
    console.log(
      "\nDRY RUN ONLY. No records were inserted.\n" +
      "Review the counts, then run with --commit to import."
    );
    return;
  }

  if (toInsert.length === 0) {
    console.log("Nothing to insert.");
    return;
  }

  let inserted = 0;
  const errors = [];

  // Insert in batches so one validation error doesn't require
  // processing all students as a single operation.
  for (let i = 0; i < toInsert.length; i += 50) {
    const batch = toInsert.slice(i, i + 50);

    try {
      const result = await Student.insertMany(
        batch.map(({ student }) => student),
        { ordered: false }
      );

      inserted += result.length;
      console.log(`Inserted ${inserted}/${toInsert.length}`);
    } catch (error) {
      if (error.insertedDocs) {
        inserted += error.insertedDocs.length;
      }

      errors.push(error.message);
      console.error("Batch insertion error:", error.message);
    }
  }

  console.log("\n--- IMPORT SUMMARY ---");
  console.log(`Inserted: ${inserted}`);
  console.log(`Planned: ${toInsert.length}`);
  console.log(`Batches with errors: ${errors.length}`);

  if (errors.length) {
    console.log(
      "Inspect the errors before retrying. Some records may already have been inserted."
    );
  }
}

main()
  .catch((error) => {
    console.error("Import failed:", error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await mongoose.disconnect();
  });
