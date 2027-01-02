output "dynamodb_table_name" {
  description = "Name of the Sangam DynamoDB table."
  value       = aws_dynamodb_table.main.name
}

output "dynamodb_table_arn" {
  description = "ARN of the Sangam DynamoDB table."
  value       = aws_dynamodb_table.main.arn
}

output "web_bucket_name" {
  description = "Name of the private S3 bucket for static web assets."
  value       = aws_s3_bucket.web.bucket
}

output "web_bucket_arn" {
  description = "ARN of the private S3 bucket for static web assets."
  value       = aws_s3_bucket.web.arn
}

output "cloudfront_distribution_id" {
  description = "ID of the CloudFront distribution."
  value       = aws_cloudfront_distribution.web.id
}

output "cloudfront_domain_name" {
  description = "Default domain name of the CloudFront distribution."
  value       = aws_cloudfront_distribution.web.domain_name
}

output "budget_name" {
  description = "Name of the monthly AWS Budget."
  value       = aws_budgets_budget.monthly.name
}

output "http_api_id" {
  description = "ID of the API Gateway HTTP API."
  value       = aws_apigatewayv2_api.http.id
}

output "http_api_endpoint" {
  description = "Base invoke URL of the API Gateway HTTP API."
  value       = aws_apigatewayv2_api.http.api_endpoint
}

output "ws_api_id" {
  description = "ID of the API Gateway WebSocket API."
  value       = aws_apigatewayv2_api.ws.id
}

output "ws_api_endpoint" {
  description = "Base invoke URL of the API Gateway WebSocket API."
  value       = aws_apigatewayv2_api.ws.api_endpoint
}
