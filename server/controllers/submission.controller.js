const asyncHandler = require("../utils/asyncHandler");
const ApiResponse  = require("../utils/ApiResponse");
const ApiError    = require("../utils/ApiError");
const Submission  = require("../models/Submission");
const Project     = require("../models/Project");
const User        = require("../models/User");
const jobQueue    = require("../utils/jobQueue");
const { sendDeliverableNotification } = require("../services/email.service");
const {
  assertProjectFreelancer,
  assertProjectClient,
  assertProjectParticipant,
} = require("../utils/projectAccess");

/**
 * Freelancer submits project deliverables
 */
exports.createSubmission = asyncHandler(async (req, res) => {
  const { projectId, title, description, attachments } = req.body;

  const project = await Project.findById(projectId);
  if (!project) throw new ApiError(404, "Project not found");

  assertProjectFreelancer(project, req.user, "Only the assigned freelancer or an admin can submit deliverables");

  // Get current version count for this project
  const previousSubmissionsCount = await Submission.countDocuments({ project: projectId });

  const submission = await Submission.create({
    project: projectId,
    freelancer: req.user._id,
    title,
    description,
    attachments: attachments || [],
    version: previousSubmissionsCount + 1,
    status: "submitted",
  });

  // Update project status to review if active
  if (project.status === "active") {
    project.status = "on_hold"; // Pending client review
    await project.save();
  }

  // Enqueue Deliverable Email Card to Client with retries
  const clientUserId = project.clientUser || project.owner;
  if (clientUserId) {
    User.findById(clientUserId).select("name email").then((clientUserObj) => {
      if (clientUserObj?.email) {
        jobQueue.enqueue(
          "email:deliverable_submitted",
          () => sendDeliverableNotification(clientUserObj.email, clientUserObj.name, submission, project, "submitted"),
          { maxAttempts: 3, baseDelayMs: 1000 }
        );
      }
    }).catch(() => {});
  }

  ApiResponse.created(res, "Work deliverable submitted successfully", { submission });
});

/**
 * Client requests revision on a submission
 */
exports.requestRevision = asyncHandler(async (req, res) => {
  const { submissionId } = req.params;
  const { clientFeedback } = req.body;

  const submission = await Submission.findById(submissionId);
  if (!submission) throw new ApiError(404, "Submission not found");

  const project = await Project.findById(submission.project);
  if (!project) throw new ApiError(404, "Project not found");
  assertProjectClient(project, req.user, "Only the project client or an admin can request revisions");

  submission.status = "revision_requested";
  submission.clientFeedback = clientFeedback || "Revisions requested";
  submission.reviewedAt = new Date();
  await submission.save();

  // Re-activate project for freelancer to work
  await Project.findByIdAndUpdate(submission.project, { status: "active" });

  ApiResponse.success(res, "Revision requested", { submission });
});

/**
 * Client approves a submission
 */
exports.approveSubmission = asyncHandler(async (req, res) => {
  const { submissionId } = req.params;
  const { clientFeedback } = req.body;

  const submission = await Submission.findById(submissionId).populate("project");
  if (!submission) throw new ApiError(404, "Submission not found");
  if (!submission.project) throw new ApiError(404, "Associated project not found");

  assertProjectClient(submission.project, req.user, "Only the project client or an admin can approve deliverables");

  submission.status = "approved";
  submission.clientFeedback = clientFeedback || "Deliverable approved!";
  submission.reviewedAt = new Date();
  await submission.save();

  // Enqueue Deliverable Approved Email Card to Freelancer with retries
  if (submission.freelancer) {
    User.findById(submission.freelancer).select("name email").then((freelancerObj) => {
      if (freelancerObj?.email) {
        jobQueue.enqueue(
          "email:deliverable_approved",
          () => sendDeliverableNotification(freelancerObj.email, freelancerObj.name, submission, submission.project, "approved"),
          { maxAttempts: 3, baseDelayMs: 1000 }
        );
      }
    }).catch(() => {});
  }

  ApiResponse.success(res, "Deliverable approved successfully", { submission });
});

/**
 * Get submissions for a project
 */
exports.getProjectSubmissions = asyncHandler(async (req, res) => {
  const project = await Project.findById(req.params.projectId);
  if (!project) throw new ApiError(404, "Project not found");
  assertProjectParticipant(project, req.user, "You are not authorized to view submissions for this project");

  const submissions = await Submission.find({ project: req.params.projectId })
    .populate("freelancer", "name email avatar")
    .sort({ version: -1 });

  ApiResponse.success(res, "Project submissions fetched", { submissions });
});
