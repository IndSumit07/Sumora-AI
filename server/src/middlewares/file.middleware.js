import multer from "multer";
import { CONFIG } from "../configs/app.config.js";

const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fields: 8,
    fieldSize: 100 * 1024,
    fileSize: CONFIG.upload.MAX_FILE_SIZE_BYTES,
  },
});

export default upload;
