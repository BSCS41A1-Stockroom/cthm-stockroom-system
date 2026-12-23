"use strict";
const express=require("express");
const {authenticate,requireRoles}=require("../middleware/auth");
const {downloadDocument,listDocuments,verifyDocument,verifyDocumentPublic}=require("../controllers/documentArchiveController");
const router=express.Router();
// Public, like receipt verification: a SHA-256 cannot be guessed and the answer holds no personal data.
router.get("/verify/:sha256",verifyDocumentPublic);
router.use(authenticate);
router.post("/verify",requireRoles("admin"),verifyDocument);
router.get("/request/:id",requireRoles("student","professor","staff","department_head","admin"),listDocuments);
router.get("/:documentId/download",requireRoles("student","professor","staff","department_head","admin"),downloadDocument);
module.exports=router;
