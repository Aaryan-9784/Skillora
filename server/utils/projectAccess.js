const ApiError = require("./ApiError");

const idStr = (val) => {
  if (!val) return null;
  if (typeof val === "object" && val._id) return val._id.toString();
  return val.toString();
};

const isProjectClient = (project, user) => {
  if (!project || !user) return false;
  if (user.role === "admin") return true;

  const uid = idStr(user._id);
  if (idStr(project.clientUser) === uid) return true;
  if (user.clientRef && idStr(project.clientId) === idStr(user.clientRef)) return true;
  if (project.createdByRole === "client" && idStr(project.owner) === uid) return true;
  return false;
};

const isProjectFreelancer = (project, user) => {
  if (!project || !user) return false;
  if (user.role === "admin") return true;

  const uid = idStr(user._id);
  if (idStr(project.assignedFreelancer) === uid) return true;
  if (project.createdByRole !== "client" && idStr(project.owner) === uid) return true;
  return false;
};

const isProjectParticipant = (project, user) => {
  if (!project || !user) return false;
  if (user.role === "admin") return true;

  const uid = idStr(user._id);
  if (idStr(project.owner) === uid) return true;
  return isProjectClient(project, user) || isProjectFreelancer(project, user);
};

const assertProjectClient = (project, user, message = "Only the project client or an admin can perform this action") => {
  if (!isProjectClient(project, user)) {
    throw ApiError.forbidden(message);
  }
};

const assertProjectFreelancer = (project, user, message = "Only the assigned freelancer or an admin can perform this action") => {
  if (!isProjectFreelancer(project, user)) {
    throw ApiError.forbidden(message);
  }
};

const assertProjectParticipant = (project, user, message = "You are not authorized to access this project") => {
  if (!isProjectParticipant(project, user)) {
    throw ApiError.forbidden(message);
  }
};

module.exports = {
  isProjectClient,
  isProjectFreelancer,
  isProjectParticipant,
  assertProjectClient,
  assertProjectFreelancer,
  assertProjectParticipant,
};
