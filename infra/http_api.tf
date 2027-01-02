locals {
  http_handlers = {
    health          = "GET /health"
    createChannel   = "POST /channels"
    getChannelState = "GET /channels/{id}/state"
    createInvite    = "POST /channels/{id}/invites"
    revokeInvite    = "DELETE /invites/{hash}"
  }
}

data "aws_iam_policy_document" "lambda_assume" {
  statement {
    actions = ["sts:AssumeRole"]

    principals {
      type        = "Service"
      identifiers = ["lambda.amazonaws.com"]
    }
  }
}

resource "aws_iam_role" "lambda_exec" {
  name               = "${var.project_name}-${var.environment}-http-lambda-exec"
  assume_role_policy = data.aws_iam_policy_document.lambda_assume.json
}

resource "aws_iam_role" "health_exec" {
  name               = "${var.project_name}-${var.environment}-health-lambda-exec"
  assume_role_policy = data.aws_iam_policy_document.lambda_assume.json
}

resource "aws_cloudwatch_log_group" "http" {
  for_each = local.http_handlers

  name              = "/aws/lambda/${var.project_name}-${var.environment}-${each.key}"
  retention_in_days = 7
}

data "aws_iam_policy_document" "lambda_logs" {
  statement {
    actions   = ["logs:CreateLogStream", "logs:PutLogEvents"]
    resources = [for k, group in aws_cloudwatch_log_group.http : "${group.arn}:*" if k != "health"]
  }
}

resource "aws_iam_role_policy" "lambda_logs" {
  name   = "${var.project_name}-${var.environment}-http-lambda-logs"
  role   = aws_iam_role.lambda_exec.id
  policy = data.aws_iam_policy_document.lambda_logs.json
}

data "aws_iam_policy_document" "health_logs" {
  statement {
    actions   = ["logs:CreateLogStream", "logs:PutLogEvents"]
    resources = ["${aws_cloudwatch_log_group.http["health"].arn}:*"]
  }
}

resource "aws_iam_role_policy" "health_logs" {
  name   = "${var.project_name}-${var.environment}-health-lambda-logs"
  role   = aws_iam_role.health_exec.id
  policy = data.aws_iam_policy_document.health_logs.json
}

data "aws_iam_policy_document" "lambda_dynamodb" {
  statement {
    actions = [
      "dynamodb:GetItem",
      "dynamodb:PutItem",
      "dynamodb:Query",
      "dynamodb:UpdateItem",
    ]
    resources = [aws_dynamodb_table.main.arn]
  }
}

resource "aws_iam_role_policy" "lambda_dynamodb" {
  name   = "${var.project_name}-${var.environment}-http-lambda-dynamodb"
  role   = aws_iam_role.lambda_exec.id
  policy = data.aws_iam_policy_document.lambda_dynamodb.json
}

resource "aws_lambda_function" "http" {
  for_each = local.http_handlers

  function_name    = "${var.project_name}-${var.environment}-${each.key}"
  role             = each.key == "health" ? aws_iam_role.health_exec.arn : aws_iam_role.lambda_exec.arn
  filename         = "${path.module}/../apps/api/dist/http/${each.key}.zip"
  source_code_hash = filebase64sha256("${path.module}/../apps/api/dist/http/${each.key}.zip")
  runtime          = "nodejs24.x"
  architectures    = ["arm64"]
  handler          = "index.handler"
  memory_size      = 256
  timeout          = 10

  environment {
    variables = each.key == "health" ? {
      LOG_LEVEL = "info"
      } : {
      TABLE_NAME       = aws_dynamodb_table.main.name
      AUTH0_ISSUER_URL = var.auth0_issuer_url
      AUTH0_AUDIENCE   = var.auth0_audience
      LOG_LEVEL        = "info"
    }
  }

  depends_on = [
    aws_cloudwatch_log_group.http,
    aws_iam_role_policy.health_logs,
    aws_iam_role_policy.lambda_logs,
    aws_iam_role_policy.lambda_dynamodb,
  ]
}

resource "aws_apigatewayv2_api" "http" {
  name          = "${var.project_name}-${var.environment}-http-api"
  protocol_type = "HTTP"

  cors_configuration {
    allow_origins = concat(
      ["https://${aws_cloudfront_distribution.web.domain_name}"],
      var.extra_cors_origins,
    )
    allow_methods = ["GET", "POST", "DELETE", "OPTIONS"]
    allow_headers = ["authorization", "content-type"]
  }
}

resource "aws_apigatewayv2_stage" "default" {
  api_id      = aws_apigatewayv2_api.http.id
  name        = "$default"
  auto_deploy = true

  default_route_settings {
    throttling_rate_limit  = 20
    throttling_burst_limit = 50
  }
}

resource "aws_apigatewayv2_integration" "http" {
  for_each = local.http_handlers

  api_id                 = aws_apigatewayv2_api.http.id
  integration_type       = "AWS_PROXY"
  integration_uri        = aws_lambda_function.http[each.key].invoke_arn
  payload_format_version = "2.0"
}

resource "aws_apigatewayv2_route" "http" {
  for_each = local.http_handlers

  api_id    = aws_apigatewayv2_api.http.id
  route_key = each.value
  target    = "integrations/${aws_apigatewayv2_integration.http[each.key].id}"
}

resource "aws_lambda_permission" "http" {
  for_each = local.http_handlers

  statement_id  = "AllowHttpApiInvoke"
  action        = "lambda:InvokeFunction"
  function_name = aws_lambda_function.http[each.key].function_name
  principal     = "apigateway.amazonaws.com"
  source_arn    = "${aws_apigatewayv2_api.http.execution_arn}/*/${replace(each.value, " ", "")}"
}
