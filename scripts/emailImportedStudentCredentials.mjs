
import dotenv from "dotenv";
import mongoose from "mongoose";
import xlsx from "xlsx";
import path from "path";
import crypto from "crypto";
import bcrypt from "bcryptjs";
import { fileURLToPath } from "url";
import Student from "../models/studentModel.js";
import {
  transporter,
  formattedDate,
  newUserStudentRegisterEmailWithLoginDetails,
} from "../NodeMailer.js";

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
const LIMIT_ARG = process.argv.find((arg) =>
  arg.startsWith("--limit=")
);
const LIMIT = LIMIT_ARG ? Number(LIMIT_ARG.split("=")[1]) : Infinity;

const FILES = [
  { file: "LLM_Student_Data.xlsx", program: "LL.M. (2 Years)" },
  { file: "Student data Ballb.xlsx", program: "B.A. LL.B. (5 Years)" },
  { file: "Student_Data_llb.xlsx", program: "LL.B. (3 Years)" },
];

const clean = (value) => {
  if (value === null || value === undefined) return "";
  return String(value).trim();
};

const normalize = (value) => clean(value).toLowerCase();

const generatePassword = () => crypto.randomBytes(6).toString("hex");

function studentKey(student) {
  const d = student.studentDetails || {};
  const a = student.academicDetails || {};

  return [
    normalize(d.firstName),
    normalize(d.middleName),
    normalize(d.lastName),
    normalize(d.emailAddress),
    normalize(a.program),
    normalize(a.batch?.name),
  ].join("|");
}

function readImportedStudents() {
  const records = [];
  const seen = new Set();

  for (const source of FILES) {
    const filePath = path.join(ROOT, source.file);
    const workbook = xlsx.readFile(filePath, { cellDates: true });
    const sheet = workbook.Sheets[workbook.SheetNames[0]];
    const rows = xlsx.utils.sheet_to_json(sheet, { defval: null });

    for (const row of rows) {
      const firstName = clean(row["First Name"]);
      const lastName = clean(row["Last Name"]);
      const batchName = clean(row["Batch"]);

      if (!firstName || !lastName || !batchName) continue;

      const student = {
        studentDetails: {
          firstName,
          middleName: clean(row["Middle Name"]),
          lastName,
          emailAddress: normalize(row["Email"]),
        },
        academicDetails: {
          program: clean(row["Program"]) || source.program,
          batch: { name: batchName },
        },
      };

      const key = studentKey(student);
      if (seen.has(key)) continue;

      seen.add(key);
      records.push(student);
    }
  }

  return records;
}

async function main() {
  if (LIMIT_ARG && (!Number.isInteger(LIMIT) || LIMIT < 1)) {
    throw new Error("--limit must be a positive integer");
  }

  const mongoUri =
    process.env.MONGO_DB_URI || process.env.MONGODB_URI;

  if (!mongoUri) throw new Error("MongoDB URI missing from .env");

  await mongoose.connect(mongoUri);

  try {
    const imported = readImportedStudents();
    const keys = [...new Set(imported.map(studentKey))];

    const matched = await Student.find({
      $or: imported.map((student) => {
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
    });

    const importedKeys = new Set(keys);
    const candidates = matched.filter((student) =>
      importedKeys.has(studentKey(student))
    );

    const eligible = candidates.filter((student) => {
      const missingPassword =
        !student.password || !String(student.password).trim();
      const missingStudentId =
        !student.studentId || !String(student.studentId).trim();

      return missingPassword && missingStudentId;
    });

    const withEmail = eligible.filter((student) =>
      Boolean(normalize(student.studentDetails?.emailAddress))
    );
    const withoutEmail = eligible.length - withEmail.length;
    const selected = withEmail.slice(0, LIMIT);

    console.log({
      mode: COMMIT ? "COMMIT" : "DRY RUN",
      spreadsheetUniqueRecords: imported.length,
      databaseMatches: candidates.length,
      missingCredentials: eligible.length,
      withEmail: withEmail.length,
      withoutEmail,
      selectedForProcessing: selected.length,
    });

    if (!COMMIT) {
      console.log("Dry run only. No changes made and no emails sent.");
      return;
    }

    let sent = 0;
    let failed = 0;
    let skipped = 0;

    for (const student of selected) {
      const email = normalize(student.studentDetails.emailAddress);
      const name = student.studentDetails.firstName || "Student";

      // Recheck immediately before modifying this record.
      const current = await Student.findOne({
        _id: student._id,
        $and: [
          {
            $or: [
              { password: { $exists: false } },
              { password: null },
              { password: "" },
            ],
          },
          {
            $or: [
              { studentId: { $exists: false } },
              { studentId: null },
              { studentId: "" },
            ],
          },
        ],
      });

      if (!current) {
        skipped++;
        console.log(`SKIPPED: record changed before processing`);
        continue;
      }

      const password = generatePassword();
      current.password = await bcrypt.hash(password, 10);
      current.studentId = crypto.randomUUID();

      try {
        await current.save();
      } catch (error) {
        failed++;
        console.error(`DATABASE SAVE FAILED: ${error.message}`);
        continue;
      }

      try {
        await transporter.sendMail({
          from: `${process.env.SMTP_COMPANY} <${process.env.SMTP_EMAIL_USER}>`,
          to: email,
          subject: "Student Registration - Login Details",
          text: `Hello ${name}, your student account is ready. Your temporary password is included in this email.`,
          html: newUserStudentRegisterEmailWithLoginDetails(
            name,
            email,
            password,
            formattedDate
          ),
        });

        sent++;
        console.log(`EMAIL ACCEPTED: ${email}`);
      } catch (error) {
        failed++;
        // Do not reset credentials: SMTP failure can be ambiguous.
        // The account has a password now; investigate and arrange a
        // password reset or controlled resend before retrying this student.
        console.error(
          `EMAIL FAILED; CREDENTIALS SAVED for ${email}: ${error.message}`
        );
      }
    }

    console.log({
      emailsAcceptedBySmtp: sent,
      failures: failed,
      skipped,
      note: "SMTP acceptance does not guarantee inbox delivery.",
    });
  } finally {
    await mongoose.disconnect();
  }
}

main().catch(async (error) => {
  console.error(error);
  await mongoose.disconnect().catch(() => {});
  process.exitCode = 1;
});
