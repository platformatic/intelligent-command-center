'use strict'
const {
  queryPrometheus
} = require('./prom')

const createJobsMessagesSentQuery = (appId) =>
  `icc_jobs_messages_sent{applicationId="${appId}"}`
const createJobsMessagesFailedQuery = (appId) =>
  `icc_jobs_messages_failed{applicationId="${appId}"}`
const createJobsMessagesRetriesQuery = (appId) =>
  `icc_jobs_messages_retries{applicationId="${appId}"}`
const createAverageExecutionTimeQuery = (appId) =>
  `icc_jobs_messages_execution_time_sum{applicationId="${appId}"} / icc_jobs_messages_sent{applicationId="${appId}"}`

const jobSelector = (jobId, applicationMatcher) =>
  applicationMatcher ? `jobId="${jobId}", ${applicationMatcher}` : `jobId="${jobId}"`
const createJobMessagesSentQuery = (jobId, m) => `icc_jobs_messages_sent{${jobSelector(jobId, m)}}`
const createJobMessagesFailedQuery = (jobId, m) => `icc_jobs_messages_failed{${jobSelector(jobId, m)}}`
const createJobMessagesRetriesQuery = (jobId, m) => `icc_jobs_messages_retries{${jobSelector(jobId, m)}}`
const createJobAverageExecutionTimeQuery = (jobId, m) => `icc_jobs_messages_execution_time_sum{${jobSelector(jobId, m)}} / icc_jobs_messages_sent{${jobSelector(jobId, m)}}`

const getJobsMetrics = async (appId) => {
  const messagesSentQuery = createJobsMessagesSentQuery(appId)
  const messagesFailedQuery = createJobsMessagesFailedQuery(appId)
  const messagesRetriesQuery = createJobsMessagesRetriesQuery(appId)
  const averageExecutionTimeQuery = createAverageExecutionTimeQuery(appId)

  const [messagesSentRes, messagesFailedRes, messagesRetriesRes, averageExecutionTimeRes] = await Promise.all([
    queryPrometheus(messagesSentQuery),
    queryPrometheus(messagesFailedQuery),
    queryPrometheus(messagesRetriesQuery),
    queryPrometheus(averageExecutionTimeQuery)
  ])

  const averageExecutionTime = parseFloat(averageExecutionTimeRes?.data?.result[0]?.value[1]) || 0
  const sentMessages = parseFloat(messagesSentRes?.data?.result[0]?.value[1]) || 0
  const failures = parseFloat(messagesFailedRes?.data?.result[0]?.value[1]) || 0
  const totalRetries = parseFloat(messagesRetriesRes?.data?.result[0]?.value[1]) || 0
  const successes = sentMessages - failures
  const res = {
    averageExecutionTime,
    successes,
    failures,
    sentMessages,
    totalRetries
  }
  return res
}

// `applicationMatcher` narrows the job to the visible applications: `null`
// means no restriction and `''` that none is visible.
const getJobMetrics = async (jobId, applicationMatcher = null) => {
  if (applicationMatcher === '') {
    return { averageExecutionTime: 0, successes: 0, failures: 0, sentMessages: 0, totalRetries: 0 }
  }
  const messagesSentQuery = createJobMessagesSentQuery(jobId, applicationMatcher)
  const messagesFailedQuery = createJobMessagesFailedQuery(jobId, applicationMatcher)
  const messagesRetriesQuery = createJobMessagesRetriesQuery(jobId, applicationMatcher)
  const averageExecutionTimeQuery = createJobAverageExecutionTimeQuery(jobId, applicationMatcher)

  const [messagesSentRes, messagesFailedRes, messagesRetriesRes, averageExecutionTimeRes] = await Promise.all([
    queryPrometheus(messagesSentQuery),
    queryPrometheus(messagesFailedQuery),
    queryPrometheus(messagesRetriesQuery),
    queryPrometheus(averageExecutionTimeQuery)
  ])

  const averageExecutionTime = parseFloat(averageExecutionTimeRes?.data?.result[0]?.value[1]) || 0
  const sentMessages = parseFloat(messagesSentRes?.data?.result[0]?.value[1]) || 0
  const failures = parseFloat(messagesFailedRes?.data?.result[0]?.value[1]) || 0
  const totalRetries = parseFloat(messagesRetriesRes?.data?.result[0]?.value[1]) || 0
  const successes = sentMessages - failures
  const res = {
    averageExecutionTime,
    successes,
    failures,
    sentMessages,
    totalRetries
  }
  return res
}

module.exports = {
  getJobsMetrics,
  getJobMetrics
}
